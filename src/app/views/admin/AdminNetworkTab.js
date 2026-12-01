import { el } from '../../dom.js';
import { filterRealProviders, openPullProductsModal, openSyncPricesModal } from '../../components/Modals.js';
import { apiFetch, loadAdminData, setState, showToast, state } from '../../state.js';

// ==================== 1. EXTENDED USERS + ACTIONS PANEL ====================
export function renderUsersExtendedTab() {
  const { lang, adminUsersExtended, adminUsersFilter, adminVipTiers, selectedAdminUserModal } = state;
  const isAr = lang === 'ar';

  const sortSelect = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white' },
    el('option', { value: 'newest', selected: adminUsersFilter.sort === 'newest', text: isAr ? 'الأحدث تسجيلاً' : 'Newest' }),
    el('option', { value: 'balance', selected: adminUsersFilter.sort === 'balance', text: isAr ? 'الأعلى رصيداً' : 'Highest Balance' }),
    el('option', { value: 'spent', selected: adminUsersFilter.sort === 'spent', text: isAr ? 'الأعلى صرفاً' : 'Highest Spend' }),
    el('option', { value: 'name', selected: adminUsersFilter.sort === 'name', text: isAr ? 'الاسم أبجدياً' : 'Name A-Z' })
  );
  const searchInput = el('input', {
    type: 'text',
    value: adminUsersFilter.q || '',
    placeholder: isAr ? 'ID أو اسم المستخدم أو البريد...' : 'ID, username or email...',
    className: 'flex-1 min-w-[180px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });

  const renderUserActionsPanel = (u) => {
    const fullNameIn = el('input', { type: 'text', value: u.full_name || '', className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
    const emailIn = el('input', { type: 'email', value: u.email || '', className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
    const countryIn = el('input', { type: 'text', value: u.country || '', placeholder: isAr ? 'البلد' : 'Country', className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
    const phoneIn = el('input', { type: 'tel', dir: 'ltr', value: u.phone || '', placeholder: '+967...', className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num' });
    const vipSel = el(
      'select',
      { className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' },
      el('option', { value: '', text: isAr ? 'بدون عضوية' : 'None' }),
      ...(adminVipTiers || []).map((v) =>
        el('option', { value: v.id, selected: Number(u.vip_tier_id) === Number(v.id), text: isAr ? v.name_ar : v.name_en })
      )
    );
    const discountIn = el('input', {
      type: 'number',
      min: '0',
      max: '95',
      step: '0.5',
      value: u.discount_percent ?? 0,
      className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num',
    });
    const balAdjIn = el('input', { type: 'number', step: '0.01', value: '0', className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num' });
    const debitLimitIn = el('input', { type: 'number', step: '0.5', value: u.debit_limit_usd ?? 0, className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num' });
    const debitEnabledCb = el('input', { type: 'checkbox', checked: Boolean(u.debit_enabled) });
    const resetDebitCb = el('input', { type: 'checkbox' });
    const activeCb = el('input', { type: 'checkbox', checked: Boolean(u.is_active) });
    const apiCb = el('input', { type: 'checkbox', checked: Boolean(u.api_enabled) });
    const regenCb = el('input', { type: 'checkbox' });

    return el(
      'div',
      { className: 'rounded-2xl border border-[#881337]/30 dark:border-rose-500/40 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-sm' },
      el(
        'div',
        { className: 'flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3' },
        el('h3', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: `${isAr ? 'إدارة الحساب' : 'Manage Account'}: @${u.username} (#${u.id})` }),
        el('button', {
          type: 'button',
          className: 'px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer',
          text: isAr ? 'إغلاق' : 'Close',
          onClick: () => setState({ selectedAdminUserModal: null }),
        })
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3' },
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'الاسم الكامل' : 'Full Name' }), fullNameIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'البريد الإلكتروني' : 'Email' }), emailIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'البلد' : 'Country' }), countryIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'رقم الهاتف' : 'Phone' }), phoneIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'عضوية VIP' : 'VIP Tier' }), vipSel),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'نسبة الخصم المباشر (%)' : 'Direct Discount (%)' }), discountIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'تعديل الرصيد (+/- $)' : 'Balance Adjust ($)' }), balAdjIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'سقف الرصيد المدين ($)' : 'Debit Limit ($)' }), debitLimitIn)
      ),
      el(
        'div',
        { className: 'flex flex-wrap gap-4 text-xs' },
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, activeCb, el('span', { text: isAr ? 'الحساب نشط' : 'Account Active' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, debitEnabledCb, el('span', { text: isAr ? 'تفعيل الرصيد المدين' : 'Enable Debit' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, resetDebitCb, el('span', { text: isAr ? 'تصفير الدين الحالي' : 'Reset Current Debt' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, apiCb, el('span', { text: isAr ? 'تفعيل الـ API' : 'Enable API' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, regenCb, el('span', { text: isAr ? 'توليد توكن API جديد' : 'Regenerate Token' }))
      ),
      el('button', {
        type: 'button',
        className: 'px-5 py-2.5 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
        text: isAr ? 'حفظ تغييرات المستخدم' : 'Save User Changes',
        onClick: async () => {
          const parsedDiscount = Number(discountIn.value || 0);
          if (!Number.isFinite(parsedDiscount) || parsedDiscount < 0 || parsedDiscount > 95) {
            showToast(isAr ? 'نسبة الخصم يجب أن تكون بين 0 و 95%' : 'Discount must be between 0 and 95%', 'error');
            return;
          }
          await apiFetch(`/api/admin/users/${u.id}/extended`, {
            method: 'PATCH',
            body: {
              full_name: fullNameIn.value.trim(),
              email: emailIn.value.trim(),
              country: countryIn.value.trim(),
              phone: phoneIn.value.trim(),
              vip_tier_id: vipSel.value ? Number(vipSel.value) : null,
              discount_percent: parsedDiscount,
              adjust_balance_usd: Number(balAdjIn.value || 0),
              debit_enabled: debitEnabledCb.checked,
              debit_limit_usd: Number(debitLimitIn.value || 0),
              reset_debit: resetDebitCb.checked,
              is_active: activeCb.checked,
              api_enabled: apiCb.checked,
              regenerate_token: regenCb.checked,
            },
          });
          setState({ selectedAdminUserModal: null });
          showToast(isAr ? 'تم تحديث بيانات المستخدم بنجاح' : 'User updated', 'success');
          await loadAdminData();
        },
      })
    );
  };

  return el(
    'div',
    { className: 'space-y-4' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center gap-2.5',
        onSubmit: async (e) => {
          e.preventDefault();
          state.adminUsersFilter = { sort: sortSelect.value, q: searchInput.value };
          await loadAdminData();
        },
      },
      sortSelect,
      searchInput,
      el('button', {
        type: 'submit',
        className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
        text: isAr ? 'تطبيق' : 'Apply',
      })
    ),

    selectedAdminUserModal ? renderUserActionsPanel(selectedAdminUserModal) : null,

    el(
      'div',
      { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto' },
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
            el('th', { className: 'p-3 text-start', text: isAr ? 'المستخدم' : 'User' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'العضوية' : 'VIP' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الرصيد' : 'Balance' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المصروف' : 'Spent' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المدين' : 'Debit' }),
            el('th', { className: 'p-3 text-start', text: 'API' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'إجراءات' : 'Actions' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
          ...(adminUsersExtended || []).map((u) =>
            el(
              'tr',
              {},
              el('td', { className: 'p-3 font-mono-num', text: String(u.id) }),
              el(
                'td',
                { className: 'p-3' },
                el('p', { className: 'font-bold text-slate-900 dark:text-white', text: `${u.full_name} (@${u.username})` }),
                el('p', {
                  className: 'text-[11px] text-slate-500',
                  text: [u.email, u.country, u.phone].filter(Boolean).join(' · '),
                })
              ),
              el(
                'td',
                { className: 'p-3 text-slate-700 dark:text-slate-300' },
                el('div', { className: 'flex flex-wrap items-center gap-1.5' },
                  el('span', { text: u.vip_name_ar || '—' }),
                  Number(u.discount_percent || 0) > 0
                    ? el('span', {
                        className: 'px-1.5 py-0.5 rounded-md bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 text-[10px] font-bold font-mono-num',
                        text: `-${Number(u.discount_percent)}%`,
                      })
                    : null
                )
              ),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(u.balance_usd || 0).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num text-rose-700 dark:text-rose-400', text: `$${Number(u.total_spent_usd || 0).toFixed(2)}` }),
              el('td', {
                className: 'p-3 font-mono-num',
                text: u.debit_enabled ? `$${Number(u.debit_balance_usd || 0).toFixed(2)} / $${Number(u.debit_limit_usd || 0).toFixed(2)}` : '—',
              }),
              el('td', { className: 'p-3', text: u.api_enabled ? '✓' : '—' }),
              el(
                'td',
                { className: 'p-3' },
                el('button', {
                  type: 'button',
                  className: 'px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-[#881337] hover:text-white font-semibold cursor-pointer whitespace-nowrap',
                  text: isAr ? 'إجراءات' : 'Actions',
                  onClick: () => setState({ selectedAdminUserModal: u }),
                })
              )
            )
          )
        )
      )
    )
  );
}

// ==================== 2. DEBIT BALANCE USERS TABLE ====================
export function renderDebitUsersTab() {
  const { lang, adminDebitUsers } = state;
  const isAr = lang === 'ar';

  return el(
    'div',
    { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto' },
    el('div', {
      className: 'px-5 py-4 border-b border-slate-100 dark:border-slate-800 text-sm font-bold text-slate-900 dark:text-white',
      text: isAr ? 'المستخدمون الذين لديهم رصيد مدين مفعّل' : 'Users with Debit Credit Enabled',
    }),
    el(
      'table',
      { className: 'w-full text-xs text-start' },
      el(
        'thead',
        { className: 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800' },
        el(
          'tr',
          {},
          el('th', { className: 'p-3 text-start', text: isAr ? 'المستخدم' : 'User' }),
          el('th', { className: 'p-3 text-start', text: isAr ? 'الرصيد الحالي' : 'Current Balance' }),
          el('th', { className: 'p-3 text-start', text: isAr ? 'سقف الدين المسموح' : 'Debit Limit' }),
          el('th', { className: 'p-3 text-start', text: isAr ? 'المبلغ المستخدم من سقف الدين' : 'Used Debit' }),
          el('th', { className: 'p-3 text-start', text: isAr ? 'المتبقي من سقف الدين' : 'Remaining Debit' }),
          el('th', { className: 'p-3 text-start', text: isAr ? 'إجراءات' : 'Actions' })
        )
      ),
      el(
        'tbody',
        { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
        ...(adminDebitUsers || []).map((u) => {
          const limit = Number(u.debit_limit_usd || 0);
          const used = Number(u.debit_balance_usd || 0);
          const remaining = Math.max(0, limit - used);
          const limitInput = el('input', {
            type: 'number',
            step: '1',
            value: limit,
            className: 'w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs font-mono-num',
          });
          return el(
            'tr',
            {},
            el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: `${u.full_name} (@${u.username})` }),
            el('td', { className: 'p-3 font-mono-num text-emerald-700 dark:text-emerald-400', text: `$${Number(u.balance_usd || 0).toFixed(2)}` }),
            el('td', { className: 'p-3' }, limitInput),
            el('td', { className: 'p-3 font-mono-num font-bold text-rose-700 dark:text-rose-400', text: `$${used.toFixed(2)}` }),
            el('td', { className: 'p-3 font-mono-num font-bold text-rose-700 dark:text-rose-400', text: `$${remaining.toFixed(2)}` }),
            el(
              'td',
              { className: 'p-3' },
              el(
                'div',
                { className: 'flex items-center gap-2 whitespace-nowrap' },
                el('button', {
                  type: 'button',
                  className: 'px-2.5 py-1 rounded-lg bg-[#881337] text-white font-semibold cursor-pointer',
                  text: isAr ? 'تحديث السقف' : 'Save Limit',
                  onClick: async () => {
                    await apiFetch(`/api/admin/users/${u.id}/extended`, {
                      method: 'PATCH',
                      body: { debit_enabled: true, debit_limit_usd: Number(limitInput.value || 0) },
                    });
                    showToast(isAr ? 'تم تحديث سقف الدين' : 'Limit updated', 'success');
                    await loadAdminData();
                  },
                }),
                used > 0
                  ? el('button', {
                      type: 'button',
                      className: 'px-2.5 py-1 rounded-lg bg-emerald-700 text-white font-semibold cursor-pointer',
                      text: isAr ? 'تسديد/تصفير الدين' : 'Reset Debt',
                      onClick: async () => {
                        await apiFetch(`/api/admin/users/${u.id}/extended`, {
                          method: 'PATCH',
                          body: { reset_debit: true },
                        });
                        showToast(isAr ? 'تم تصفير الدين' : 'Debt cleared', 'success');
                        await loadAdminData();
                      },
                    })
                  : null
              )
            )
          );
        })
      )
    )
  );
}

// ==================== 3. TOP SPENDERS («الأكثر صرفاً») ====================
export function renderTopSpendersTab() {
  const { lang, adminTopSpenders, adminSpendersFilter, adminVipTiers, selectedSpenderModal } = state;
  const isAr = lang === 'ar';

  const sortSel = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' },
    el('option', { value: 'spent', selected: adminSpendersFilter.sort === 'spent', text: isAr ? 'الأكثر إنفاقاً' : 'Highest Spent' }),
    el('option', { value: 'orders', selected: adminSpendersFilter.sort === 'orders', text: isAr ? 'الأكثر طلبات' : 'Most Orders' })
  );
  const periodSel = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' },
    el('option', { value: 'all', selected: adminSpendersFilter.period === 'all', text: isAr ? 'كل الأوقات' : 'All Time' }),
    el('option', { value: 'today', selected: adminSpendersFilter.period === 'today', text: isAr ? 'اليوم' : 'Today' }),
    el('option', { value: 'month', selected: adminSpendersFilter.period === 'month', text: isAr ? 'هذا الشهر' : 'This Month' }),
    el('option', { value: 'year', selected: adminSpendersFilter.period === 'year', text: isAr ? 'هذه السنة' : 'This Year' })
  );
  const vipSel = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' },
    el('option', { value: '0', text: isAr ? 'جميع العضويات' : 'All VIP Tiers' }),
    ...(adminVipTiers || []).map((v) =>
      el('option', { value: v.id, selected: Number(adminSpendersFilter.vip_tier_id) === Number(v.id), text: isAr ? v.name_ar : v.name_en })
    )
  );
  const qInput = el('input', {
    type: 'text',
    value: adminSpendersFilter.q || '',
    placeholder: isAr ? 'بحث بالاسم أو المعرف...' : 'Search user...',
    className: 'flex-1 min-w-[160px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs',
  });

  return el(
    'div',
    { className: 'space-y-4' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center gap-2.5',
        onSubmit: async (e) => {
          e.preventDefault();
          state.adminSpendersFilter = {
            sort: sortSel.value,
            period: periodSel.value,
            vip_tier_id: Number(vipSel.value || 0),
            q: qInput.value,
          };
          await loadAdminData();
        },
      },
      sortSel,
      periodSel,
      vipSel,
      qInput,
      el('button', { type: 'submit', className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer whitespace-nowrap', text: isAr ? 'تطبيق الفلاتر' : 'Apply Filters' }),
      el('button', {
        type: 'button',
        className: 'px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap',
        text: isAr ? 'مسح الكل' : 'Clear All',
        onClick: async () => {
          state.adminSpendersFilter = { sort: 'spent', period: 'all', vip_tier_id: 0, q: '' };
          await loadAdminData();
        },
      })
    ),

    selectedSpenderModal
      ? el(
          'div',
          { className: 'rounded-2xl border border-rose-300 dark:border-rose-700 bg-rose-50/60 dark:bg-rose-950/30 p-4 flex items-center justify-between gap-4' },
          el(
            'div',
            { className: 'space-y-1 text-xs' },
            el('p', { className: 'font-bold text-sm text-slate-900 dark:text-white', text: `${selectedSpenderModal.full_name} (@${selectedSpenderModal.username})` }),
            el('p', { className: 'text-slate-600 dark:text-slate-300', text: `${selectedSpenderModal.email} · ${isAr ? 'العضوية:' : 'VIP:'} ${selectedSpenderModal.vip_name_ar || '—'}` }),
            el('p', { className: 'font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `${isAr ? 'إجمالي الصرف:' : 'Total Spent:'} $${Number(selectedSpenderModal.total_spent_usd).toFixed(2)} (${selectedSpenderModal.orders_count} ${isAr ? 'طلب' : 'orders'})` })
          ),
          el('button', {
            type: 'button',
            className: 'px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs cursor-pointer',
            text: isAr ? 'إغلاق' : 'Close',
            onClick: () => setState({ selectedSpenderModal: null }),
          })
        )
      : null,

    el(
      'div',
      { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto' },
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
            el('th', { className: 'p-3 text-start', text: isAr ? 'المستخدم' : 'User' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'العضوية' : 'VIP' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'عدد الطلبات' : 'Orders' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'إجمالي الصرف' : 'Total Spent' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'عرض' : 'View' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
          ...(adminTopSpenders || []).map((s, idx) =>
            el(
              'tr',
              {},
              el('td', { className: 'p-3 font-mono-num font-bold', text: String(idx + 1) }),
              el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: `${s.full_name} (@${s.username})` }),
              el('td', { className: 'p-3', text: s.vip_name_ar || '—' }),
              el('td', { className: 'p-3 font-mono-num', text: String(s.orders_count || 0) }),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(s.total_spent_usd || 0).toFixed(2)}` }),
              el(
                'td',
                { className: 'p-3' },
                el('button', {
                  type: 'button',
                  className: 'px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-semibold cursor-pointer',
                  text: isAr ? 'عرض' : 'View',
                  onClick: () => setState({ selectedSpenderModal: s }),
                })
              )
            )
          )
        )
      )
    )
  );
}

// ==================== 4. AGENTS («إدارة الوكلاء») ====================
export function renderAgentsTab() {
  const { lang, adminAgents } = state;
  const isAr = lang === 'ar';

  const nameIn = el('input', { type: 'text', required: true, placeholder: isAr ? 'اسم الوكيل' : 'Agent Name', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
  const addrIn = el('input', { type: 'text', placeholder: isAr ? 'العنوان / المدينة' : 'Address', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
  const callIn = el('input', { type: 'text', placeholder: isAr ? 'النداء / المكتب' : 'Call Sign', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
  const phoneIn = el('input', { type: 'text', placeholder: isAr ? 'رقم الهاتف' : 'Phone', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num' });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          await apiFetch('/api/admin/agents', {
            method: 'POST',
            body: {
              name: nameIn.value.trim(),
              address: addrIn.value.trim(),
              call_sign: callIn.value.trim(),
              phone: phoneIn.value.trim(),
            },
          });
          showToast(isAr ? 'تمت إضافة الوكيل' : 'Agent added', 'success');
          await loadAdminData();
        },
      },
      el('h2', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: isAr ? 'إضافة وكيل جديد' : 'Add New Agent' }),
      el('div', { className: 'grid grid-cols-1 sm:grid-cols-4 gap-3' }, nameIn, addrIn, callIn, phoneIn),
      el('button', { type: 'submit', className: 'px-5 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer', text: isAr ? 'إضافة الوكيل' : 'Add Agent' })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800' },
      ...(adminAgents || []).map((a) =>
        el(
          'div',
          { className: 'p-4 flex items-center justify-between gap-4 text-xs' },
          el(
            'div',
            { className: 'space-y-0.5' },
            el('p', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: `${a.name} ${a.call_sign ? `(${a.call_sign})` : ''}` }),
            el('p', { className: 'text-slate-500', text: `${a.address || '—'} · ${a.phone || '—'}` })
          ),
          el('button', {
            type: 'button',
            className: 'px-3 py-1 rounded-lg text-rose-600 hover:bg-rose-50 font-semibold cursor-pointer',
            text: isAr ? 'حذف' : 'Delete',
            onClick: async () => {
              await apiFetch(`/api/admin/agents/${a.id}`, { method: 'DELETE' });
              await loadAdminData();
            },
          })
        )
      )
    )
  );
}

// ==================== 5. REFERRALS («الإحالات والعمولات») ====================
export function renderReferralsTab() {
  const { lang, adminReferrals } = state;
  const isAr = lang === 'ar';
  const pctIn = el('input', {
    type: 'number',
    step: '0.1',
    min: '0',
    max: '25',
    value: adminReferrals?.commission_percent ?? 2,
    className: 'w-32 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num',
  });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-wrap items-center gap-3',
        onSubmit: async (e) => {
          e.preventDefault();
          await apiFetch('/api/admin/referrals/settings', {
            method: 'PATCH',
            body: { commission_percent: Number(pctIn.value || 0) },
          });
          showToast(isAr ? 'تم حفظ نسبة عمولة الإحالة' : 'Commission saved', 'success');
          await loadAdminData();
        },
      },
      el('label', { className: 'text-xs font-bold text-slate-800 dark:text-slate-100', text: isAr ? 'نسبة عمولة الإحالة (%):' : 'Referral Commission (%):' }),
      pctIn,
      el('button', { type: 'submit', className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer', text: isAr ? 'حفظ النسبة' : 'Save Rate' })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto' },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          { className: 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800' },
          el(
            'tr',
            {},
            el('th', { className: 'p-3 text-start', text: isAr ? 'المُحيل' : 'Referrer' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المسجّل' : 'Referred' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'العمولة المكتسبة' : 'Commission' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'التاريخ' : 'Date' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
          ...(adminReferrals?.referrals || []).map((r) =>
            el(
              'tr',
              {},
              el('td', { className: 'p-3 font-bold', text: `@${r.referrer_username}` }),
              el('td', { className: 'p-3', text: `@${r.referred_username}` }),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(r.commission_usd || 0).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num text-slate-500', text: r.created_at })
            )
          )
        )
      )
    )
  );
}

// ==================== 6. NOTIFICATIONS ADMIN («إشعارات النظام») ====================
export function renderNotificationsAdminTab() {
  const { lang, adminNotifications, adminUsers } = state;
  const isAr = lang === 'ar';

  const targetSel = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' },
    el('option', { value: '', text: isAr ? 'إرسال للجميع (إشعار عام)' : 'Broadcast to All Users' }),
    ...(adminUsers || []).map((u) => el('option', { value: u.id, text: `${u.full_name} (@${u.username})` }))
  );
  const titleIn = el('input', { type: 'text', required: true, placeholder: isAr ? 'عنوان الإشعار' : 'Title', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
  const msgIn = el('textarea', { rows: 2, required: true, placeholder: isAr ? 'نص الإشعار للمستخدمين...' : 'Message...', className: 'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          await apiFetch('/api/admin/notifications', {
            method: 'POST',
            body: {
              user_id: targetSel.value ? Number(targetSel.value) : null,
              title: titleIn.value.trim(),
              message: msgIn.value.trim(),
            },
          });
          showToast(isAr ? 'تم إرسال الإشعار بنجاح' : 'Notification sent', 'success');
          await loadAdminData();
        },
      },
      el('h2', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: isAr ? 'إرسال إشعار جديد' : 'Send Notification' }),
      el('div', { className: 'grid grid-cols-1 sm:grid-cols-2 gap-3' }, targetSel, titleIn),
      msgIn,
      el('button', { type: 'submit', className: 'px-5 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer', text: isAr ? 'إرسال الإشعار' : 'Send Notification' })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800' },
      ...(adminNotifications || []).map((n) =>
        el(
          'div',
          { className: 'p-4 space-y-1 text-xs' },
          el(
            'div',
            { className: 'flex items-center justify-between gap-2' },
            el('p', { className: 'font-bold text-slate-900 dark:text-white', text: n.title }),
            el('span', {
              className: 'rounded-lg bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold',
              text: n.target_username ? `@${n.target_username}` : isAr ? 'الكل' : 'All Users',
            })
          ),
          el('p', { className: 'text-slate-600 dark:text-slate-300', text: n.message }),
          el('p', { className: 'font-mono-num text-[11px] text-slate-400', text: n.created_at })
        )
      )
    )
  );
}

// ==================== 7. API CLIENTS («العملاء المرتبطين بـ API») ====================
export function renderApiClientsTab() {
  const { lang, adminApiClients, adminApiClientsSearch } = state;
  const isAr = lang === 'ar';
  const sum = adminApiClients?.summary || {};
  const clients = adminApiClients?.clients || [];

  const searchIn = el('input', {
    type: 'text',
    value: adminApiClientsSearch || '',
    placeholder: isAr ? 'بحث باسم العميل أو البريد...' : 'Search API client...',
    className: 'flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs',
  });

  return el(
    'div',
    { className: 'space-y-4' },
    el(
      'div',
      { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3.5' },
      el('div', { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4' }, el('p', { className: 'text-xs text-slate-500', text: isAr ? 'عدد العملاء المرتبطين' : 'Connected API Clients' }), el('p', { className: 'text-2xl font-bold font-mono-num text-[#881337] dark:text-rose-400 mt-1', text: String(sum.clients_count || 0) })),
      el('div', { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4' }, el('p', { className: 'text-xs text-slate-500', text: isAr ? 'إجمالي عدد الطلبات' : 'Total API Orders' }), el('p', { className: 'text-2xl font-bold font-mono-num text-slate-900 dark:text-white mt-1', text: String(sum.total_orders || 0) })),
      el('div', { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4' }, el('p', { className: 'text-xs text-slate-500', text: isAr ? 'مجموع مبالغ الطلبات' : 'Total API Volume' }), el('p', { className: 'text-2xl font-bold font-mono-num text-emerald-700 dark:text-emerald-400 mt-1', text: `$${Number(sum.total_amount_usd || 0).toFixed(2)}` }))
    ),

    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap gap-2',
        onSubmit: async (e) => {
          e.preventDefault();
          state.adminApiClientsSearch = searchIn.value;
          await loadAdminData();
        },
      },
      searchIn,
      el('button', { type: 'submit', className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer', text: isAr ? 'بحث' : 'Search' }),
      el('button', {
        type: 'button',
        className: 'px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer',
        text: isAr ? 'إعادة تعيين' : 'Reset',
        onClick: async () => {
          state.adminApiClientsSearch = '';
          await loadAdminData();
        },
      })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto' },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          { className: 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800' },
          el(
            'tr',
            {},
            el('th', { className: 'p-3 text-start', text: isAr ? 'العميل' : 'Client' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الرصيد' : 'Balance' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'عدد طلبات API' : 'API Orders' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'إجمالي المبالغ' : 'Total Spent' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
          ...clients.map((c) =>
            el(
              'tr',
              {},
              el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: `${c.full_name} (@${c.username})` }),
              el('td', { className: 'p-3 font-mono-num', text: `$${Number(c.balance_usd || 0).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num font-bold', text: String(c.api_orders_count || 0) }),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(c.api_orders_total_usd || 0).toFixed(2)}` })
            )
          )
        )
      )
    )
  );
}

// ==================== 8. EXTERNAL PROVIDERS («إدارة المزودين الخارجيين») ====================
export function renderProvidersTab() {
  const { lang, adminProviders, adminProducts } = state;
  const isAr = lang === 'ar';
  const busyMap = state.providerProfileBusy || {};

  const parseSavedProfile = (pr) => {
    if (!pr?.last_profile_json) return null;
    try {
      const parsed = JSON.parse(String(pr.last_profile_json));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };

  const fetchProviderProfileInfo = async (pr) => {
    setState({ providerProfileBusy: { ...(state.providerProfileBusy || {}), [pr.id]: true } });
    try {
      const res = await apiFetch(`/api/admin/providers/${pr.id}/fetch-profile`, {
        method: 'POST',
      });
      const updatedProv = res.provider;
      const nextList = (state.adminProviders || []).map((item) =>
        Number(item.id) === Number(pr.id) && updatedProv ? updatedProv : item
      );
      setState({
        adminProviders: nextList,
        providerProfileBusy: { ...(state.providerProfileBusy || {}), [pr.id]: false },
      });
      const prof = res.profile || {};
      const balStr = `${Number(prof.balance || 0).toFixed(2)} ${prof.currency || 'USD'}`;
      showToast(
        isAr
          ? `تم جلب معلومات ${pr.name} — الرصيد: ${balStr}`
          : `Fetched info for ${pr.name} — Balance: ${balStr}`,
        'success'
      );
    } catch (err) {
      await loadAdminData().catch(() => null);
      setState({
        providerProfileBusy: { ...(state.providerProfileBusy || {}), [pr.id]: false },
      });
      showToast(err.message || (isAr ? 'تعذر جلب معلومات المزود' : 'Failed to fetch provider info'), 'error');
    }
  };

  const normalizeProviderTypeForUi = (ptype) => {
    const norm = String(ptype || 'meqdad').trim().toLowerCase();
    if (norm === 'technorex' || norm === 'alfaore_store') return 'technorex';
    if (norm === 'ahminix' || norm === 'zein_store') return 'ahminix';
    return 'meqdad';
  };

  const getProviderTypeLabel = (ptype) => {
    const norm = normalizeProviderTypeForUi(ptype);
    if (norm === 'technorex') return isAr ? 'تيكنوريكس' : 'Technorex';
    if (norm === 'ahminix') return 'ahminix';
    return isAr ? 'مقداد' : 'Meqdad';
  };

  const PROVIDER_TYPE_OPTIONS = [
    { value: 'meqdad', label: isAr ? 'مقداد' : 'Meqdad' },
    { value: 'technorex', label: isAr ? 'تيكنوريكس' : 'Technorex' },
    { value: 'ahminix', label: 'ahminix' },
  ];

  const getPlaceholderForType = (ptype) => {
    const norm = normalizeProviderTypeForUi(ptype);
    if (norm === 'technorex') return 'https://api.alfaore-store.com';
    if (norm === 'ahminix') return 'https://api.zein-store.com';
    return 'https://mhd-game.com';
  };

  const nameIn = el('input', { type: 'text', required: true, placeholder: isAr ? 'اسم المزوّد' : 'Provider Name', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });
  const typeSel = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white' },
    ...PROVIDER_TYPE_OPTIONS.map((opt) => el('option', { value: opt.value, text: opt.label }))
  );
  const urlIn = el('input', { type: 'url', dir: 'ltr', required: true, placeholder: 'https://mhd-game.com', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num' });
  typeSel.addEventListener('change', () => {
    urlIn.placeholder = getPlaceholderForType(typeSel.value);
  });
  const tokenIn = el('input', { type: 'text', dir: 'ltr', placeholder: 'API Token / Key', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num' });
  const notesIn = el('input', { type: 'text', placeholder: isAr ? 'ملاحظات (اختياري)' : 'Notes', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' });

  const linkProdSel = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' },
    ...(adminProducts || []).map((p) => el('option', { value: p.id, text: isAr ? p.name_ar : p.name_en }))
  );
  const realProviders = filterRealProviders(adminProviders);
  const linkProvSel = el(
    'select',
    { className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs' },
    el('option', { value: '', text: isAr ? 'بدون مزود (تنفيذ يدوي)' : 'No Provider (Manual)' }),
    ...realProviders.map((pr) => el('option', { value: pr.id, text: pr.name }))
  );
  const linkCodeIn = el('input', { type: 'text', dir: 'ltr', placeholder: isAr ? 'كود الخدمة لدى المزود' : 'Provider Service Code', className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num' });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            await apiFetch('/api/admin/providers', {
              method: 'POST',
              body: {
                name: nameIn.value.trim(),
                api_url: urlIn.value.trim(),
                api_token: tokenIn.value.trim(),
                provider_type: normalizeProviderTypeForUi(typeSel.value),
                auth_type: 'api_token',
                auth_config: {},
                notes: notesIn.value.trim(),
              },
            });
            showToast(isAr ? 'تمت إضافة المزوّد بنجاح' : 'Provider added', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el('div', { className: 'flex flex-wrap items-center justify-between gap-2' },
        el('div', { className: 'space-y-0.5' },
          el('h2', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: isAr ? 'المزودون الخارجيون (API Providers)' : 'External API Providers' }),
          el('p', {
            className: 'text-[11px] text-slate-500 dark:text-slate-400',
            text: isAr
              ? 'إدارة روابط المزودين ورموز API (يدعم: مقداد، تيكنوريكس، ahminix) وفحص الرصيد وحالة الحساب مباشرة.'
              : 'Manage external API providers (Meqdad, Technorex, ahminix), pull catalogs, and inspect live balance.',
          })
        ),
        el('div', { className: 'flex flex-wrap items-center gap-2' },
          el('button', {
            type: 'button',
            className: 'px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'سحب منتجات' : 'Pull Products',
            onClick: () => openPullProductsModal(),
          }),
          el('button', {
            type: 'button',
            className: 'px-3.5 py-2 rounded-xl bg-[#9F1239] hover:bg-[#BE123C] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? 'تحديث أسعار' : 'Update Prices',
            onClick: () => openSyncPricesModal(),
          })
        )
      ),
      el('div', { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3' }, nameIn, typeSel, urlIn, tokenIn, notesIn),
      el('button', { type: 'submit', className: 'px-5 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer', text: isAr ? 'إضافة المزوّد' : 'Add Provider' })
    ),

    // Providers List with API Info & Fetch Profile Info Card
    el(
      'div',
      { className: 'space-y-3' },
      ...realProviders.length === 0
        ? [
            el('div', {
              className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-xs text-slate-500',
              text: isAr ? 'لا يوجد مزودون مضافون حالياً' : 'No external providers configured yet',
            }),
          ]
        : realProviders.map((pr) => {
            const currentPtype = normalizeProviderTypeForUi(pr.provider_type);
            const cardTypeSel = el(
              'select',
              { className: 'rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white' },
              ...PROVIDER_TYPE_OPTIONS.map((opt) =>
                el('option', { value: opt.value, text: opt.label, selected: currentPtype === opt.value })
              )
            );
            const tokIn = el('input', {
              type: 'password',
              dir: 'ltr',
              value: pr.api_token || '',
              placeholder: 'api-token',
              className: 'flex-1 min-w-[160px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono-num',
            });
            const showTokBtn = el('button', {
              type: 'button',
              className: 'px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold cursor-pointer whitespace-nowrap',
              text: isAr ? 'إظهار' : 'Show',
              onClick: () => {
                tokIn.type = tokIn.type === 'password' ? 'text' : 'password';
                showTokBtn.textContent = tokIn.type === 'password' ? (isAr ? 'إظهار' : 'Show') : isAr ? 'إخفاء' : 'Hide';
              },
            });
            const activeCb = el('input', { type: 'checkbox', checked: Boolean(pr.is_active) });
            const isBusy = Boolean(busyMap[pr.id]);
            const savedProfile = parseSavedProfile(pr);
            const hasSuccessProfile = savedProfile && savedProfile.ok !== false;
            const hasFailedProfile = savedProfile && savedProfile.ok === false;
            const userLabel =
              savedProfile?.user_display ||
              savedProfile?.email ||
              (typeof savedProfile?.raw_user === 'string'
                ? savedProfile.raw_user
                : savedProfile?.raw_user?.email || savedProfile?.raw_user?.name || '—');

            return el(
              'div',
              { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3 shadow-sm' },
              el(
                'div',
                { className: 'flex flex-wrap items-start justify-between gap-3' },
                el(
                  'div',
                  { className: 'space-y-1 min-w-0' },
                  el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-2' },
                    el('h3', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: pr.name }),
                    el('span', {
                      className: `px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${
                        pr.is_active
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                      }`,
                      text: pr.is_active ? (isAr ? 'مفعّل' : 'Active') : isAr ? 'معطّل' : 'Disabled',
                    }),
                    el('span', {
                      className:
                        'px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
                      text: getProviderTypeLabel(pr.provider_type),
                    })
                  ),
                  el('p', {
                    dir: 'ltr',
                    className: 'font-mono-num text-[11px] text-rose-600 dark:text-rose-400 break-all',
                    text: pr.api_url,
                  }),
                  pr.notes
                    ? el('p', { className: 'text-[11px] text-slate-500 dark:text-slate-400', text: pr.notes })
                    : null
                ),
                el(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2' },
                  el('button', {
                    type: 'button',
                    disabled: isBusy,
                    className:
                      'px-3 py-1.5 rounded-lg bg-[#9F1239] hover:bg-[#BE123C] disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap',
                    text: isBusy
                      ? isAr
                        ? 'جاري الجلب...'
                        : 'Fetching...'
                      : isAr
                        ? 'جلب معلومات'
                        : 'Fetch Info',
                    onClick: () => fetchProviderProfileInfo(pr),
                  }),
                  el('button', {
                    type: 'button',
                    className: 'px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
                    text: isAr ? 'سحب منتجات' : 'Pull',
                    onClick: () => openPullProductsModal(pr.id),
                  }),
                  el('button', {
                    type: 'button',
                    className: 'px-3 py-1.5 rounded-lg bg-[#881337] hover:bg-[#9F1239] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
                    text: isAr ? 'حفظ' : 'Save',
                    onClick: async () => {
                      try {
                        await apiFetch(`/api/admin/providers/${pr.id}`, {
                          method: 'PATCH',
                          body: {
                            api_token: tokIn.value.trim(),
                            provider_type: normalizeProviderTypeForUi(cardTypeSel.value),
                            auth_type: 'api_token',
                            auth_config: {},
                            is_active: activeCb.checked,
                          },
                        });
                        showToast(isAr ? 'تم حفظ المزوّد' : 'Provider saved', 'success');
                        await loadAdminData();
                      } catch (err) {
                        showToast(err.message, 'error');
                      }
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'px-3 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-semibold cursor-pointer whitespace-nowrap',
                    text: isAr ? 'حذف' : 'Delete',
                    onClick: async () => {
                      await apiFetch(`/api/admin/providers/${pr.id}`, { method: 'DELETE' });
                      await loadAdminData();
                    },
                  })
                )
              ),

              el(
                'div',
                { className: 'flex flex-wrap items-center gap-3 pt-1' },
                el(
                  'div',
                  { className: 'flex flex-1 min-w-[240px] items-center gap-1.5' },
                  el('span', { className: 'text-[11px] font-semibold text-slate-500 whitespace-nowrap', text: 'API Token:' }),
                  tokIn,
                  showTokBtn
                ),
                el(
                  'div',
                  { className: 'flex items-center gap-1.5' },
                  el('span', { className: 'text-[11px] font-semibold text-slate-500 whitespace-nowrap', text: isAr ? 'النوع:' : 'Type:' }),
                  cardTypeSel
                ),
                el(
                  'label',
                  { className: 'inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer' },
                  activeCb,
                  el('span', { text: isAr ? 'الحالة مفعّل' : 'Provider Enabled' })
                )
              ),


              // Saved Fetched Profile Summary Strip
              hasSuccessProfile
                ? el(
                    'div',
                    {
                      className:
                        'rounded-xl border border-rose-200/80 dark:border-rose-800/50 bg-rose-50/60 dark:bg-rose-950/25 p-3.5 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs',
                    },
                    el(
                      'div',
                      {},
                      el('span', { className: 'block text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'الرصيد الحالي' : 'Balance' }),
                      el('span', {
                        dir: 'ltr',
                        className: 'font-mono-num text-sm font-extrabold text-emerald-700 dark:text-emerald-400',
                        text: `${Number(savedProfile.balance ?? 0).toFixed(2)} ${savedProfile.currency || 'USD'}`,
                      })
                    ),
                    el(
                      'div',
                      {},
                      el('span', { className: 'block text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'الحساب / البريد الإلكتروني' : 'Account / Email' }),
                      el('span', {
                        dir: 'ltr',
                        className: 'font-mono-num font-bold text-slate-900 dark:text-white break-all',
                        text: savedProfile.email && savedProfile.email !== userLabel
                          ? `${userLabel} (${savedProfile.email})`
                          : userLabel || '—',
                      })
                    ),
                    el(
                      'div',
                      {},
                      el('span', { className: 'block text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'حالة الاتصال' : 'Connection Status' }),
                      el('span', {
                        className: 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold text-[11px]',
                        text: `${savedProfile.status || 'OK'} · ${isAr ? 'متصل' : 'Connected'}`,
                      })
                    ),
                    el(
                      'div',
                      { className: 'flex items-center justify-between gap-2 sm:flex-col sm:items-end' },
                      el('div', { className: 'text-start sm:text-end' },
                        el('span', { className: 'block text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'آخر تحديث' : 'Last Sync' }),
                        el('span', {
                          dir: 'ltr',
                          className: 'font-mono-num text-[11px] text-slate-700 dark:text-slate-300',
                          text: savedProfile.fetched_at || pr.last_profile_at || '—',
                        })
                      ),
                      el('button', {
                        type: 'button',
                        disabled: isBusy,
                        className: 'px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 text-[11px] font-semibold cursor-pointer hover:bg-rose-100/60 dark:hover:bg-rose-900/40',
                        text: isAr ? 'تحديث فوري' : 'Refresh',
                        onClick: () => fetchProviderProfileInfo(pr),
                      })
                    )
                  )
                : hasFailedProfile
                  ? el(
                      'div',
                      {
                        className:
                          'rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/30 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300',
                      },
                      el('div', { className: 'space-y-0.5' },
                        el('p', {
                          className: 'font-bold',
                          text: `${isAr ? 'فشل الاتصال بالمزوّد:' : 'Connection Error:'} ${savedProfile.error || 'ERROR'}`,
                        }),
                        el('p', {
                          dir: 'ltr',
                          className: 'font-mono-num text-[11px] opacity-80',
                          text: `${isAr ? 'آخر محاولة:' : 'Last attempt:'} ${savedProfile.fetched_at || pr.last_profile_at || '—'}`,
                        })
                      ),
                      el('button', {
                        type: 'button',
                        disabled: isBusy,
                        className: 'px-3 py-1 rounded-lg bg-[#881337] hover:bg-[#9F1239] text-white text-[11px] font-semibold cursor-pointer',
                        text: isAr ? 'إعادة المحاولة' : 'Retry',
                        onClick: () => fetchProviderProfileInfo(pr),
                      })
                    )
                  : el('p', {
                      className: 'text-[11px] text-slate-400 dark:text-slate-500 italic',
                      text: isAr
                        ? 'اضغط على زر «جلب معلومات» أعلاه لفحص التوكن وعرض الرصيد الحالي وحالة الحساب وحفظها.'
                        : 'Click "Fetch Info" above to inspect wallet balance, account status, and save details.',
                    })
            );
          })
    ),

    // Link Product to External Provider
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          await apiFetch('/api/admin/providers/link-product', {
            method: 'POST',
            body: {
              product_id: Number(linkProdSel.value),
              provider_id: linkProvSel.value ? Number(linkProvSel.value) : null,
              provider_product_code: linkCodeIn.value.trim(),
            },
          });
          showToast(isAr ? 'تم ربط المنتج بالمزود الخارجي' : 'Product linked', 'success');
          await loadAdminData();
        },
      },
      el('h3', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: isAr ? 'ربط منتج بمزود خارجي' : 'Link Product to External Provider' }),
      el('div', { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3' }, linkProdSel, linkProvSel, linkCodeIn),
      el('button', { type: 'submit', className: 'px-5 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold cursor-pointer', text: isAr ? 'حفظ الربط' : 'Save Link' })
    )
  );
}

