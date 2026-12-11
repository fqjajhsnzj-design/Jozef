import { el } from '../../dom.js';
import { filterRealProviders, openPullProductsModal, openSyncPricesModal } from '../../components/Modals.js';
import { apiFetch, loadAdminData, setState, showToast, state } from '../../state.js';

// ==================== 1. EXTENDED USERS + ACTIONS PANEL ====================
export function renderUsersExtendedTab() {
  const { lang, adminUsersExtended, adminUsersFilter, adminVipTiers, selectedAdminUserModal } = state;
  const isAr = lang === 'ar';

  const sortSelect = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    el('option', { value: 'newest', selected: adminUsersFilter.sort === 'newest', text: isAr ? 'الأحدث تسجيلاً' : 'Newest' }),
    el('option', { value: 'balance', selected: adminUsersFilter.sort === 'balance', text: isAr ? 'الأعلى رصيداً' : 'Highest Balance' }),
    el('option', { value: 'spent', selected: adminUsersFilter.sort === 'spent', text: isAr ? 'الأعلى صرفاً' : 'Highest Spend' }),
    el('option', { value: 'name', selected: adminUsersFilter.sort === 'name', text: isAr ? 'الاسم أبجدياً' : 'Name A-Z' })
  );
  const searchInput = el('input', {
    type: 'text',
    value: adminUsersFilter.q || '',
    placeholder: isAr ? 'ID أو اسم المستخدم أو البريد...' : 'ID, username or email...',
    className: 'flex-1 min-w-[180px] rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const renderUserActionsPanel = (u) => {
    const fullNameIn = el('input', { type: 'text', value: u.full_name || '', className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' });
    const emailIn = el('input', { type: 'email', value: u.email || '', className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' });
    const countryIn = el('input', { type: 'text', value: u.country || '', placeholder: isAr ? 'البلد' : 'Country', className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });
    const phoneIn = el('input', { type: 'tel', dir: 'ltr', value: u.phone || '', placeholder: '+967...', className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });
    const vipSel = el(
      'select',
      { className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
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
      className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const balAdjIn = el('input', { type: 'number', step: '0.01', value: '0', className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white' });
    const debitLimitIn = el('input', { type: 'number', step: '0.5', value: u.debit_limit_usd ?? 0, className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white' });
    const debitEnabledCb = el('input', { type: 'checkbox', checked: Boolean(u.debit_enabled) });
    const resetDebitCb = el('input', { type: 'checkbox' });
    const activeCb = el('input', { type: 'checkbox', checked: Boolean(u.is_active) });
    const apiCb = el('input', { type: 'checkbox', checked: Boolean(u.api_enabled) });
    const regenCb = el('input', { type: 'checkbox' });

    return el(
      'div',
      { className: 'rounded-2xl border border-sky-300 dark:border-sky-800 bg-sky-50/70 dark:bg-[#111827] p-5 space-y-4 shadow-sm' },
      el(
        'div',
        { className: 'flex items-center justify-between border-b border-sky-200 dark:border-slate-800 pb-3' },
        el('h3', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: `${isAr ? 'إدارة الحساب' : 'Manage Account'}: @${u.username} (#${u.id})` }),
        el('button', {
          type: 'button',
          className: 'px-3 py-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs cursor-pointer transition-colors',
          text: isAr ? 'إغلاق' : 'Close',
          onClick: () => setState({ selectedAdminUserModal: null }),
        })
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3' },
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'الاسم الكامل' : 'Full Name' }), fullNameIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'البريد الإلكتروني' : 'Email' }), emailIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'البلد' : 'Country' }), countryIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'رقم الهاتف' : 'Phone' }), phoneIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'عضوية VIP' : 'VIP Tier' }), vipSel),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'نسبة الخصم المباشر (%)' : 'Direct Discount (%)' }), discountIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'تعديل الرصيد (+/- $)' : 'Balance Adjust ($)' }), balAdjIn),
        el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-600 dark:text-slate-300', text: isAr ? 'سقف الرصيد المدين ($)' : 'Debit Limit ($)' }), debitLimitIn)
      ),
      el(
        'div',
        { className: 'flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-200' },
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, activeCb, el('span', { text: isAr ? 'الحساب نشط' : 'Account Active' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, debitEnabledCb, el('span', { text: isAr ? 'تفعيل الرصيد المدين' : 'Enable Debit' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, resetDebitCb, el('span', { text: isAr ? 'تصفير الدين الحالي' : 'Reset Current Debt' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, apiCb, el('span', { text: isAr ? 'تفعيل الـ API' : 'Enable API' })),
        el('label', { className: 'inline-flex items-center gap-1.5 cursor-pointer' }, regenCb, el('span', { text: isAr ? 'توليد توكن API جديد' : 'Regenerate Token' }))
      ),
      el('button', {
        type: 'button',
        className: 'px-5 py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors',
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
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4 flex flex-wrap items-center gap-2.5',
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
        className: 'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
        text: isAr ? 'تطبيق' : 'Apply',
      })
    ),

    selectedAdminUserModal ? renderUserActionsPanel(selectedAdminUserModal) : null,

    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto' },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-b border-sky-200 dark:border-slate-800' },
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
          { className: 'divide-y divide-sky-100 dark:divide-slate-800 text-slate-900 dark:text-white' },
          ...(adminUsersExtended || []).map((u) =>
            el(
              'tr',
              { className: 'hover:bg-sky-50/50 dark:hover:bg-slate-800/40' },
              el('td', { className: 'p-3 font-mono-num text-slate-700 dark:text-slate-300', text: String(u.id) }),
              el(
                'td',
                { className: 'p-3' },
                el('p', { className: 'font-bold text-slate-900 dark:text-white', text: `${u.full_name} (@${u.username})` }),
                el('p', {
                  className: 'text-[11px] text-slate-500 dark:text-slate-400',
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
                        className: 'px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-[#0284C7] dark:text-[#38BDF8] text-[10px] font-bold font-mono-num',
                        text: `-${Number(u.discount_percent)}%`,
                      })
                    : null
                )
              ),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(u.balance_usd || 0).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num text-[#0284C7] dark:text-[#38BDF8]', text: `$${Number(u.total_spent_usd || 0).toFixed(2)}` }),
              el('td', {
                className: 'p-3 font-mono-num text-slate-700 dark:text-slate-300',
                text: u.debit_enabled ? `$${Number(u.debit_balance_usd || 0).toFixed(2)} / $${Number(u.debit_limit_usd || 0).toFixed(2)}` : '—',
              }),
              el('td', { className: 'p-3 text-slate-700 dark:text-slate-300', text: u.api_enabled ? '✓' : '—' }),
              el(
                'td',
                { className: 'p-3' },
                el('button', {
                  type: 'button',
                  className: 'px-3 py-1.5 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-[#0284C7] hover:text-white font-semibold cursor-pointer whitespace-nowrap transition-colors',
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
    { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto' },
    el('div', {
      className: 'px-5 py-4 border-b border-sky-200 dark:border-slate-800 text-sm font-bold text-slate-900 dark:text-white',
      text: isAr ? 'المستخدمون الذين لديهم رصيد مدين مفعّل' : 'Users with Debit Credit Enabled',
    }),
    el(
      'table',
      { className: 'w-full text-xs text-start' },
      el(
        'thead',
        { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-b border-sky-200 dark:border-slate-800' },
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
        { className: 'divide-y divide-sky-100 dark:divide-slate-800 text-slate-900 dark:text-white' },
        ...(adminDebitUsers || []).map((u) => {
          const limit = Number(u.debit_limit_usd || 0);
          const used = Number(u.debit_balance_usd || 0);
          const remaining = Math.max(0, limit - used);
          const limitInput = el('input', {
            type: 'number',
            step: '1',
            value: limit,
            className: 'w-20 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs font-mono-num text-slate-900 dark:text-white',
          });
          return el(
            'tr',
            { className: 'hover:bg-sky-50/50 dark:hover:bg-slate-800/40' },
            el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: `${u.full_name} (@${u.username})` }),
            el('td', { className: 'p-3 font-mono-num text-emerald-700 dark:text-emerald-400', text: `$${Number(u.balance_usd || 0).toFixed(2)}` }),
            el('td', { className: 'p-3' }, limitInput),
            el('td', { className: 'p-3 font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]', text: `$${used.toFixed(2)}` }),
            el('td', { className: 'p-3 font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]', text: `$${remaining.toFixed(2)}` }),
            el(
              'td',
              { className: 'p-3' },
              el(
                'div',
                { className: 'flex items-center gap-2 whitespace-nowrap' },
                el('button', {
                  type: 'button',
                  className: 'px-2.5 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white font-semibold cursor-pointer transition-colors',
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
                      className: 'px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer',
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
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    el('option', { value: 'spent', selected: adminSpendersFilter.sort === 'spent', text: isAr ? 'الأكثر إنفاقاً' : 'Highest Spent' }),
    el('option', { value: 'orders', selected: adminSpendersFilter.sort === 'orders', text: isAr ? 'الأكثر طلبات' : 'Most Orders' })
  );
  const periodSel = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    el('option', { value: 'all', selected: adminSpendersFilter.period === 'all', text: isAr ? 'كل الأوقات' : 'All Time' }),
    el('option', { value: 'today', selected: adminSpendersFilter.period === 'today', text: isAr ? 'اليوم' : 'Today' }),
    el('option', { value: 'month', selected: adminSpendersFilter.period === 'month', text: isAr ? 'هذا الشهر' : 'This Month' }),
    el('option', { value: 'year', selected: adminSpendersFilter.period === 'year', text: isAr ? 'هذه السنة' : 'This Year' })
  );
  const vipSel = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    el('option', { value: '0', text: isAr ? 'جميع العضويات' : 'All VIP Tiers' }),
    ...(adminVipTiers || []).map((v) =>
      el('option', { value: v.id, selected: Number(adminSpendersFilter.vip_tier_id) === Number(v.id), text: isAr ? v.name_ar : v.name_en })
    )
  );
  const qInput = el('input', {
    type: 'text',
    value: adminSpendersFilter.q || '',
    placeholder: isAr ? 'بحث بالاسم أو المعرف...' : 'Search user...',
    className: 'flex-1 min-w-[160px] rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  return el(
    'div',
    { className: 'space-y-4' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4 flex flex-wrap items-center gap-2.5',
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
      el('button', { type: 'submit', className: 'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors', text: isAr ? 'تطبيق الفلاتر' : 'Apply Filters' }),
      el('button', {
        type: 'button',
        className: 'px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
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
          { className: 'rounded-2xl border border-sky-300 dark:border-sky-800 bg-sky-50/70 dark:bg-[#111827] shadow-sm p-4 flex items-center justify-between gap-4' },
          el(
            'div',
            { className: 'space-y-1 text-xs' },
            el('p', { className: 'font-bold text-sm text-slate-900 dark:text-white', text: `${selectedSpenderModal.full_name} (@${selectedSpenderModal.username})` }),
            el('p', { className: 'text-slate-600 dark:text-slate-300', text: `${selectedSpenderModal.email} · ${isAr ? 'العضوية:' : 'VIP:'} ${selectedSpenderModal.vip_name_ar || '—'}` }),
            el('p', { className: 'font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `${isAr ? 'إجمالي الصرف:' : 'Total Spent:'} $${Number(selectedSpenderModal.total_spent_usd).toFixed(2)} (${selectedSpenderModal.orders_count} ${isAr ? 'طلب' : 'orders'})` })
          ),
          el('button', {
            type: 'button',
            className: 'px-3 py-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs cursor-pointer transition-colors',
            text: isAr ? 'إغلاق' : 'Close',
            onClick: () => setState({ selectedSpenderModal: null }),
          })
        )
      : null,

    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto' },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-b border-sky-200 dark:border-slate-800' },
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
          { className: 'divide-y divide-sky-100 dark:divide-slate-800 text-slate-900 dark:text-white' },
          ...(adminTopSpenders || []).map((s, idx) =>
            el(
              'tr',
              { className: 'hover:bg-sky-50/50 dark:hover:bg-slate-800/40' },
              el('td', { className: 'p-3 font-mono-num font-bold text-slate-900 dark:text-white', text: String(idx + 1) }),
              el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: `${s.full_name} (@${s.username})` }),
              el('td', { className: 'p-3 text-slate-600 dark:text-slate-300', text: s.vip_name_ar || '—' }),
              el('td', { className: 'p-3 font-mono-num text-slate-700 dark:text-slate-300', text: String(s.orders_count || 0) }),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(s.total_spent_usd || 0).toFixed(2)}` }),
              el(
                'td',
                { className: 'p-3' },
                el('button', {
                  type: 'button',
                  className: 'px-3 py-1 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-[#0284C7] hover:text-white font-semibold cursor-pointer transition-colors',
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

  const nameIn = el('input', { type: 'text', required: true, placeholder: isAr ? 'اسم الوكيل' : 'Agent Name', className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });
  const addrIn = el('input', { type: 'text', placeholder: isAr ? 'العنوان / المدينة' : 'Address', className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });
  const callIn = el('input', { type: 'text', placeholder: isAr ? 'النداء / المكتب' : 'Call Sign', className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });
  const phoneIn = el('input', { type: 'text', placeholder: isAr ? 'رقم الهاتف' : 'Phone', className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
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
      el('button', { type: 'submit', className: 'px-5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors', text: isAr ? 'إضافة الوكيل' : 'Add Agent' })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm divide-y divide-sky-100 dark:divide-slate-800' },
      ...(adminAgents || []).map((a) =>
        el(
          'div',
          { className: 'p-4 flex items-center justify-between gap-4 text-xs' },
          el(
            'div',
            { className: 'space-y-0.5' },
            el('p', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: `${a.name} ${a.call_sign ? `(${a.call_sign})` : ''}` }),
            el('p', { className: 'text-slate-500 dark:text-slate-400', text: `${a.address || '—'} · ${a.phone || '—'}` })
          ),
          el('button', {
            type: 'button',
            className: 'px-3 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold cursor-pointer transition-colors',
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
    className: 'w-32 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 flex flex-wrap items-center gap-3',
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
      el('label', { className: 'text-xs font-bold text-slate-900 dark:text-white', text: isAr ? 'نسبة عمولة الإحالة (%):' : 'Referral Commission (%):' }),
      pctIn,
      el('button', { type: 'submit', className: 'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors', text: isAr ? 'حفظ النسبة' : 'Save Rate' })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto' },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-b border-sky-200 dark:border-slate-800' },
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
          { className: 'divide-y divide-sky-100 dark:divide-slate-800 text-slate-900 dark:text-white' },
          ...(adminReferrals?.referrals || []).map((r) =>
            el(
              'tr',
              { className: 'hover:bg-sky-50/50 dark:hover:bg-slate-800/40' },
              el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: `@${r.referrer_username}` }),
              el('td', { className: 'p-3 text-slate-600 dark:text-slate-300', text: `@${r.referred_username}` }),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(r.commission_usd || 0).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num text-slate-500 dark:text-slate-400', text: r.created_at })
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
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    el('option', { value: '', text: isAr ? 'إرسال للجميع (إشعار عام)' : 'Broadcast to All Users' }),
    ...(adminUsers || []).map((u) => el('option', { value: u.id, text: `${u.full_name} (@${u.username})` }))
  );
  const titleIn = el('input', { type: 'text', required: true, placeholder: isAr ? 'عنوان الإشعار' : 'Title', className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });
  const msgIn = el('textarea', { rows: 2, required: true, placeholder: isAr ? 'نص الإشعار للمستخدمين...' : 'Message...', className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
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
      el('button', { type: 'submit', className: 'px-5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors', text: isAr ? 'إرسال الإشعار' : 'Send Notification' })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm divide-y divide-sky-100 dark:divide-slate-800' },
      ...(adminNotifications || []).map((n) =>
        el(
          'div',
          { className: 'p-4 space-y-1 text-xs' },
          el(
            'div',
            { className: 'flex items-center justify-between gap-2' },
            el('p', { className: 'font-bold text-slate-900 dark:text-white', text: n.title }),
            el('span', {
              className: 'rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 px-2 py-0.5 text-[11px] font-semibold',
              text: n.target_username ? `@${n.target_username}` : isAr ? 'الكل' : 'All Users',
            })
          ),
          el('p', { className: 'text-slate-600 dark:text-slate-300', text: n.message }),
          el('p', { className: 'font-mono-num text-[11px] text-slate-500 dark:text-slate-400', text: n.created_at })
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
    className: 'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  return el(
    'div',
    { className: 'space-y-4' },
    el(
      'div',
      { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3.5' },
      el('div', { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4' }, el('p', { className: 'text-xs text-slate-500 dark:text-slate-400', text: isAr ? 'عدد العملاء المرتبطين' : 'Connected API Clients' }), el('p', { className: 'text-2xl font-bold font-mono-num text-[#0284C7] dark:text-[#38BDF8] mt-1', text: String(sum.clients_count || 0) })),
      el('div', { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4' }, el('p', { className: 'text-xs text-slate-500 dark:text-slate-400', text: isAr ? 'إجمالي عدد الطلبات' : 'Total API Orders' }), el('p', { className: 'text-2xl font-bold font-mono-num text-slate-900 dark:text-white mt-1', text: String(sum.total_orders || 0) })),
      el('div', { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4' }, el('p', { className: 'text-xs text-slate-500 dark:text-slate-400', text: isAr ? 'مجموع مبالغ الطلبات' : 'Total API Volume' }), el('p', { className: 'text-2xl font-bold font-mono-num text-emerald-700 dark:text-emerald-400 mt-1', text: `$${Number(sum.total_amount_usd || 0).toFixed(2)}` }))
    ),

    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4 flex flex-wrap gap-2',
        onSubmit: async (e) => {
          e.preventDefault();
          state.adminApiClientsSearch = searchIn.value;
          await loadAdminData();
        },
      },
      searchIn,
      el('button', { type: 'submit', className: 'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors', text: isAr ? 'بحث' : 'Search' }),
      el('button', {
        type: 'button',
        className: 'px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer transition-colors',
        text: isAr ? 'إعادة تعيين' : 'Reset',
        onClick: async () => {
          state.adminApiClientsSearch = '';
          await loadAdminData();
        },
      })
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto' },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-b border-sky-200 dark:border-slate-800' },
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
          { className: 'divide-y divide-sky-100 dark:divide-slate-800 text-slate-900 dark:text-white' },
          ...clients.map((c) =>
            el(
              'tr',
              { className: 'hover:bg-sky-50/50 dark:hover:bg-slate-800/40' },
              el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: `${c.full_name} (@${c.username})` }),
              el('td', { className: 'p-3 font-mono-num text-slate-700 dark:text-slate-300', text: `$${Number(c.balance_usd || 0).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num font-bold text-slate-900 dark:text-white', text: String(c.api_orders_count || 0) }),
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

  const normalizeProviderTypeForUi = (ptype) => {
    const norm = String(ptype || 'meqdad').trim().toLowerCase();
    if (norm === 'auto' || norm === 'auto_detect' || norm === 'auto-detect') return 'auto';
    if (norm === 'technorex' || norm === 'alfaore_store') return 'technorex';
    if (norm === 'ahminix' || norm === 'zein_store') return 'ahminix';
    if (norm === 'smm' || norm === 'smm_v2' || norm === 'smm_panel') return 'smm';
    if (norm === 'custom_rest' || norm === 'generic' || norm === 'rest') return 'custom_rest';
    return 'meqdad';
  };

  const getProviderTypeLabel = (ptype) => {
    const norm = normalizeProviderTypeForUi(ptype);
    if (norm === 'technorex') return isAr ? 'تيكنو ريكس' : 'Technorex';
    if (norm === 'ahminix') return isAr ? 'أحمينكس' : 'Ahminix';
    if (norm === 'meqdad') return isAr ? 'مقداد' : 'Meqdad';
    if (norm === 'auto') return isAr ? 'تلقائي' : 'Auto';
    return isAr ? 'مقداد' : 'Meqdad';
  };

  const PROVIDER_PRESETS_UI = {
    meqdad: {
      placeholder: 'https://mhd-game.com/api',
    },
    technorex: {
      placeholder: 'https://example.com',
    },
    ahminix: {
      placeholder: 'https://example.com',
    },
  };

  const PROVIDER_TYPE_OPTIONS = [
    { value: 'meqdad', label: isAr ? 'مقداد' : 'Meqdad' },
    { value: 'technorex', label: isAr ? 'تيكنو ريكس' : 'Technorex' },
    { value: 'ahminix', label: isAr ? 'أحمينكس' : 'Ahminix' },
  ];

  const fetchProviderProfileInfo = async (pr) => {
    setState({ providerProfileBusy: { ...(state.providerProfileBusy || {}), [pr.id]: true } });
    try {
      const res = await apiFetch(`/api/admin/providers/${pr.id}/fetch-profile`, {
        method: 'POST',
        body: { auto_detect: true },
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
      const detectedLabel = updatedProv ? getProviderTypeLabel(updatedProv.provider_type) : '';
      showToast(
        isAr
          ? `تم الفحص والربط التلقائي (${detectedLabel}) — الرصيد: ${balStr}`
          : `Connected (${detectedLabel}) — Balance: ${balStr}`,
        'success'
      );
    } catch (err) {
      await loadAdminData().catch(() => null);
      setState({
        providerProfileBusy: { ...(state.providerProfileBusy || {}), [pr.id]: false },
      });
      showToast(err.message || (isAr ? 'تعذر الاتصال أو التعرف على المزود' : 'Failed to connect provider'), 'error');
    }
  };

  const getPlaceholderForType = (ptype) => {
    const preset = PROVIDER_PRESETS_UI[normalizeProviderTypeForUi(ptype)];
    return preset?.placeholder || 'https://mhd-game.com/api';
  };

  const nameIn = el('input', {
    type: 'text',
    required: true,
    placeholder: isAr ? 'اسم المزوّد (مثلاً: مقداد)' : 'Provider Name (e.g. Meqdad)',
    className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const urlIn = el('input', {
    type: 'url',
    dir: 'ltr',
    required: true,
    placeholder: 'https://mhd-game.com/api',
    className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const tokenIn = el('input', {
    type: 'text',
    dir: 'ltr',
    placeholder: isAr ? 'مفتاح الـ API (Token / Key)' : 'API Token / Key',
    className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const typeSel = el(
    'select',
    { className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    ...PROVIDER_TYPE_OPTIONS.map((opt) => el('option', { value: opt.value, text: opt.label, selected: opt.value === 'meqdad' }))
  );
  typeSel.addEventListener('change', () => {
    urlIn.placeholder = getPlaceholderForType(typeSel.value);
  });

  const addSubmitBtn = el('button', {
    type: 'submit',
    className: 'px-5 py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] disabled:opacity-60 text-white text-xs font-bold cursor-pointer transition-colors',
    text: isAr ? 'حفظ والربط التلقائي ⚡' : 'Save & Auto-Connect ⚡',
  });

  const linkProdSel = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    ...(adminProducts || []).map((p) => el('option', { value: p.id, text: isAr ? p.name_ar : p.name_en }))
  );
  const realProviders = filterRealProviders(adminProviders);
  const linkProvSel = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    el('option', { value: '', text: isAr ? 'بدون مزود (تنفيذ يدوي)' : 'No Provider (Manual)' }),
    ...realProviders.map((pr) => el('option', { value: pr.id, text: pr.name }))
  );
  const linkCodeIn = el('input', { type: 'text', dir: 'ltr', placeholder: isAr ? 'كود الخدمة لدى المزود' : 'Provider Service Code', className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500' });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3.5',
        onSubmit: async (e) => {
          e.preventDefault();
          const chosenType = normalizeProviderTypeForUi(typeSel.value);
          addSubmitBtn.disabled = true;
          addSubmitBtn.textContent = isAr ? 'جاري الفحص والربط التلقائي...' : 'Connecting...';
          try {
            const payload = {
              name: nameIn.value.trim(),
              api_url: urlIn.value.trim(),
              api_token: tokenIn.value.trim(),
              provider_type: chosenType,
              auto_connect: true,
            };
            const res = await apiFetch('/api/admin/providers', {
              method: 'POST',
              body: payload,
            });
            if (res.connected && res.profile) {
              const balStr = `${Number(res.profile.balance || 0).toFixed(2)} ${res.profile.currency || 'USD'}`;
              const typeName = getProviderTypeLabel(res.provider?.provider_type || chosenType);
              showToast(
                isAr
                  ? `تم إضافة وربط ${payload.name} تلقائياً (${typeName}) — الرصيد: ${balStr}`
                  : `Connected ${payload.name} (${typeName}) — Balance: ${balStr}`,
                'success'
              );
            } else if (res.connect_error) {
              showToast(
                isAr
                  ? `تمت إضافة ${payload.name}، تعذر الاتصال الفوري: ${res.connect_error}`
                  : `Saved ${payload.name}, connection failed: ${res.connect_error}`,
                'warning'
              );
            } else {
              showToast(isAr ? 'تمت إضافة المزوّد بنجاح' : 'Provider added', 'success');
            }
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            addSubmitBtn.disabled = false;
            addSubmitBtn.textContent = isAr ? 'حفظ والربط التلقائي ⚡' : 'Save & Auto-Connect ⚡';
          }
        },
      },
      el('div', { className: 'flex flex-wrap items-center justify-between gap-2' },
        el('div', { className: 'space-y-0.5' },
          el('h2', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: isAr ? 'إضافة مزوّد API جديد' : 'Add External API Provider' }),
          el('p', {
            className: 'text-[11px] text-slate-500 dark:text-slate-400',
            text: isAr
              ? 'أدخل اسم المزوّد والرابط ومفتاح API واختر المبرمج فقط — وسيتم الربط وتطبيق قواعد التشغيل تلقائياً.'
              : 'Enter Name, Website URL, API Key, and select the Programmer — integration rules and balance check run automatically.',
          })
        ),
        el('div', { className: 'flex flex-wrap items-center gap-2' },
          el('button', {
            type: 'button',
            className: 'px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold cursor-pointer whitespace-nowrap transition-colors',
            text: isAr ? 'سحب كامل 😎' : 'Full Pull 😎',
            onClick: () => openPullProductsModal(),
          }),
          el('button', {
            type: 'button',
            className: 'px-3.5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
            text: isAr ? 'سحب منتجات' : 'Pull Products',
            onClick: () => openPullProductsModal(),
          }),
          el('button', {
            type: 'button',
            className: 'px-3.5 py-2 rounded-xl bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 hover:bg-[#0284C7] hover:text-white text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
            text: isAr ? 'تحديث أسعار' : 'Update Prices',
            onClick: () => openSyncPricesModal(),
          })
        )
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3' },
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1', text: isAr ? 'اسم المزوّد' : 'Provider Name' }), nameIn),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1', text: isAr ? 'رابط الموقع' : 'Website URL' }), urlIn),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1', text: isAr ? 'مفتاح الـ API' : 'API Token / Key' }), tokenIn),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1', text: isAr ? 'المبرمج' : 'Programmer' }), typeSel)
      ),
      el('div', { className: 'flex items-center gap-2 pt-0.5' }, addSubmitBtn)
    ),

    // Providers List (Programmer Selector + Name, URL, Token)
    el(
      'div',
      { className: 'space-y-3' },
      ...realProviders.length === 0
        ? [
            el('div', {
              className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-8 text-center text-xs text-slate-500 dark:text-slate-400',
              text: isAr ? 'لا يوجد مزودون مضافون حالياً' : 'No external providers configured yet',
            }),
          ]
        : realProviders.map((pr) => {
            const currentPtype = normalizeProviderTypeForUi(pr.provider_type);
            const isProgrammerOption = ['meqdad', 'technorex', 'ahminix'].includes(currentPtype);
            const cardProgrammerOptions = isProgrammerOption
              ? PROVIDER_TYPE_OPTIONS
              : [{ value: currentPtype, label: getProviderTypeLabel(currentPtype) }, ...PROVIDER_TYPE_OPTIONS];
            const cardNameIn = el('input', {
              type: 'text',
              value: pr.name || '',
              placeholder: isAr ? 'اسم المزوّد' : 'Provider Name',
              className: 'w-full rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
            });
            const cardUrlIn = el('input', {
              type: 'url',
              dir: 'ltr',
              value: pr.api_url || '',
              placeholder: getPlaceholderForType(currentPtype),
              className: 'w-full rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
            });
            const cardTypeSel = el(
              'select',
              { className: 'w-full rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white' },
              ...cardProgrammerOptions.map((opt) =>
                el('option', { value: opt.value, text: opt.label, selected: currentPtype === opt.value })
              )
            );
            cardTypeSel.addEventListener('change', () => {
              cardUrlIn.placeholder = getPlaceholderForType(cardTypeSel.value);
            });

            const tokIn = el('input', {
              type: 'password',
              dir: 'ltr',
              value: pr.api_token || '',
              placeholder: 'API Token / Key',
              className: 'w-full rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
            });
            const showTokBtn = el('button', {
              type: 'button',
              className: 'px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-[#0284C7] hover:text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors',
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

            const cardSaveBtn = el('button', {
              type: 'button',
              disabled: isBusy,
              className: 'px-3 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
              text: isAr ? 'حفظ' : 'Save',
            });
            cardSaveBtn.addEventListener('click', async () => {
              const chosenType = normalizeProviderTypeForUi(cardTypeSel.value);
              const nextToken = tokIn.value.trim();
              const nextName = cardNameIn.value.trim() || pr.name;
              const nextUrl = cardUrlIn.value.trim() || pr.api_url;
              cardSaveBtn.disabled = true;
              cardSaveBtn.textContent = isAr ? 'جاري الحفظ والفحص...' : 'Saving...';
              try {
                const body = {
                  name: nextName,
                  api_url: nextUrl,
                  api_token: nextToken,
                  provider_type: chosenType,
                  is_active: activeCb.checked,
                  auto_connect: true,
                  apply_preset: true,
                };
                const res = await apiFetch(`/api/admin/providers/${pr.id}`, {
                  method: 'PATCH',
                  body,
                });
                if (res.connected && res.profile) {
                  const balStr = `${Number(res.profile.balance || 0).toFixed(2)} ${res.profile.currency || 'USD'}`;
                  const typeName = getProviderTypeLabel(res.provider?.provider_type || chosenType);
                  showToast(
                    isAr
                      ? `تم الحفظ والربط التلقائي (${typeName}) — الرصيد: ${balStr}`
                      : `Saved & connected (${typeName}) — Balance: ${balStr}`,
                    'success'
                  );
                } else if (res.connect_error) {
                  showToast(
                    isAr
                      ? `تم حفظ التعديلات، تعذر الفحص التلقائي: ${res.connect_error}`
                      : `Saved, connection warning: ${res.connect_error}`,
                    'warning'
                  );
                } else {
                  showToast(isAr ? 'تم حفظ المزوّد بنجاح' : 'Provider saved', 'success');
                }
                await loadAdminData();
              } catch (err) {
                showToast(err.message, 'error');
              } finally {
                cardSaveBtn.disabled = false;
                cardSaveBtn.textContent = isAr ? 'حفظ' : 'Save';
              }
            });

            return el(
              'div',
              { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 sm:p-5 space-y-3 shadow-sm' },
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
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                          : 'bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`,
                      text: pr.is_active ? (isAr ? 'مفعّل' : 'Active') : isAr ? 'معطّل' : 'Disabled',
                    }),
                    el('span', {
                      className:
                        'px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-[#0284C7] dark:text-[#38BDF8]',
                      text: getProviderTypeLabel(pr.provider_type),
                    }),
                    hasSuccessProfile
                      ? el('span', {
                          className:
                            'px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
                          text: isAr ? 'OK - متصل' : 'OK - Connected',
                        })
                      : null
                  ),
                  el('p', {
                    dir: 'ltr',
                    className: 'font-mono-num text-[11px] text-[#0284C7] dark:text-[#38BDF8] break-all',
                    text: pr.api_url,
                  })
                ),
                el(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2' },
                  el('button', {
                    type: 'button',
                    disabled: isBusy,
                    className:
                      'px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap transition-colors',
                    text: isBusy
                      ? isAr
                        ? 'جاري الفحص...'
                        : 'Connecting...'
                      : isAr
                        ? 'فحص والربط التلقائي ⚡'
                        : 'Test & Auto-Connect ⚡',
                    onClick: () => fetchProviderProfileInfo(pr),
                  }),
                  el('button', {
                    type: 'button',
                    className: 'px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold cursor-pointer whitespace-nowrap transition-colors',
                    text: isAr ? 'سحب كامل 😎' : 'Full Pull 😎',
                    onClick: () => openPullProductsModal(pr.id),
                  }),
                  el('button', {
                    type: 'button',
                    className: 'px-3 py-1.5 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 hover:bg-[#0284C7] hover:text-white text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                    text: isAr ? 'سحب منتجات' : 'Pull',
                    onClick: () => openPullProductsModal(pr.id),
                  }),
                  cardSaveBtn,
                  el('button', {
                    type: 'button',
                    className: 'px-3 py-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                    text: isAr ? 'حذف' : 'Delete',
                    onClick: async () => {
                      await apiFetch(`/api/admin/providers/${pr.id}`, { method: 'DELETE' });
                      await loadAdminData();
                    },
                  })
                )
              ),

              // Core 4 Simple Fields + Enable Toggle
              el(
                'div',
                { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1' },
                el('div', {}, el('label', { className: 'block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1', text: isAr ? 'اسم المزوّد' : 'Provider Name' }), cardNameIn),
                el('div', {}, el('label', { className: 'block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1', text: isAr ? 'رابط الموقع' : 'Website URL' }), cardUrlIn),
                el(
                  'div',
                  {},
                  el('label', { className: 'block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1', text: isAr ? 'مفتاح الـ API' : 'API Key / Token' }),
                  el('div', { className: 'flex items-center gap-1.5' }, tokIn, showTokBtn)
                ),
                el(
                  'div',
                  { className: 'flex flex-col justify-between' },
                  el('label', { className: 'block text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-1', text: isAr ? 'المبرمج' : 'Programmer' }),
                  el('div', { className: 'flex items-center gap-2' },
                    cardTypeSel,
                    el(
                      'label',
                      { className: 'inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap' },
                      activeCb,
                      el('span', { text: isAr ? 'مفعّل' : 'Active' })
                    )
                  )
                )
              ),

              // Saved Fetched Profile Summary Strip
              hasSuccessProfile
                ? el(
                    'div',
                    {
                      className:
                        'rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] p-3.5 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs',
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
                        className: 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-bold text-[11px]',
                        text: isAr ? `${savedProfile.status || 'OK'} - متصل` : `${savedProfile.status || 'OK'} - Connected`,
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
                        className: 'px-2.5 py-1 rounded-lg border border-sky-200 dark:border-sky-800 text-[#0284C7] dark:text-[#38BDF8] text-[11px] font-semibold cursor-pointer hover:bg-sky-100 dark:hover:bg-sky-900/40 transition-colors',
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
                          'rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-200',
                      },
                      el('div', { className: 'space-y-0.5' },
                        el('p', {
                          className: 'font-bold',
                          text: `${isAr ? 'تعذر الاتصال بالمزوّد:' : 'Connection Error:'} ${savedProfile.error || 'ERROR'}`,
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
                        className: 'px-3 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-semibold cursor-pointer transition-colors',
                        text: isAr ? 'إعادة الفحص التلقائي' : 'Retry Auto-Connect',
                        onClick: () => fetchProviderProfileInfo(pr),
                      })
                    )
                  : el('p', {
                      className: 'text-[11px] text-slate-500 dark:text-slate-400 italic',
                      text: isAr
                        ? 'اضغط على «فحص والربط التلقائي» أو «حفظ» للتعرف على البروتوكول وجلب الرصيد تلقائياً.'
                        : 'Click "Test & Auto-Connect" or "Save" to auto-detect the protocol and fetch balance.',
                    })
            );
          })
    ),

    // Link Product to External Provider
    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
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
      el('button', { type: 'submit', className: 'px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer', text: isAr ? 'حفظ الربط' : 'Save Link' })
    )
  );
}

