import { el } from '../../dom.js';
import { apiFetch, loadAdminData, setState, showToast, state } from '../../state.js';

const orderingDraft = {
  target: 'main', // 'main' | 'subcategories' | 'categories' | 'products' | 'payment_methods'
  productSearch: '',
  items: null,
  lastTarget: null,
};

const subadminDraft = {
  editingId: null,
  editPerms: [],
};

const PERMISSION_META = [
  { key: 'orders', label_ar: 'الطلبات والاعتراضات', label_en: 'Orders & Disputes' },
  { key: 'finance', label_ar: 'المالية والشحن وطرق الدفع والأرباح', label_en: 'Finance, Recharges & Payments' },
  { key: 'users', label_ar: 'المستخدمون والوكلاء والإحالات والإشعارات', label_en: 'Users, Agents & Notifications' },
  { key: 'catalog', label_ar: 'الأقسام والمنتجات والمخزون وVIP والعملات', label_en: 'Catalog, Stock, VIP & Currencies' },
  { key: 'analytics', label_ar: 'لوحة القيادة والإحصائيات', label_en: 'Dashboard Analytics' },
  { key: 'integrations', label_ar: 'المزودون وعملاء الـ API', label_en: 'Providers & API Clients' },
  { key: 'settings', label_ar: 'الإعدادات والمظهر والترتيب والفريق', label_en: 'Settings, Appearance & Team' },
];

// ==================== 4A. ORDERING MANAGER («إدارة الترتيب») ====================
export function renderOrderingTab() {
  const isAr = state.lang === 'ar';

  const loadSourceItems = (target) => {
    const cats = [...(state.categories || [])].sort(
      (a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || a.id - b.id
    );
    const prods = [...(state.adminProducts || state.products || [])].sort(
      (a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || a.id - b.id
    );
    const pms = [...(state.adminPaymentMethods || [])].sort(
      (a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || a.id - b.id
    );

    if (target === 'main') {
      return cats.filter((c) => !c.parent_id).map((c) => ({
        id: c.id,
        title: isAr ? c.name_ar : c.name_en,
        sub: isAr ? 'تصنيف رئيسي' : 'Main Category',
      }));
    }
    if (target === 'subcategories') {
      return cats.filter((c) => Boolean(c.parent_id)).map((c) => ({
        id: c.id,
        title: isAr ? c.name_ar : c.name_en,
        sub: isAr ? 'تصنيف فرعي' : 'Subcategory',
      }));
    }
    if (target === 'categories') {
      return cats.map((c) => ({
        id: c.id,
        title: isAr ? c.name_ar : c.name_en,
        sub: c.parent_id ? (isAr ? 'تصنيف فرعي' : 'Subcategory') : isAr ? 'قسم رئيسي' : 'Main',
      }));
    }
    if (target === 'products') {
      return prods.map((p) => ({
        id: p.id,
        title: isAr ? p.name_ar : p.name_en,
        sub: `$${Number(p.price_usd || 0).toFixed(2)} USD`,
      }));
    }
    if (target === 'payment_methods') {
      return pms.map((m) => ({
        id: m.id,
        title: isAr ? m.name_ar : m.name_en,
        sub: `${isAr ? 'الحد الأدنى:' : 'Min:'} $${Number(m.min_amount_usd || 0).toFixed(2)}`,
      }));
    }
    return [];
  };

  if (orderingDraft.lastTarget !== orderingDraft.target || !orderingDraft.items) {
    orderingDraft.lastTarget = orderingDraft.target;
    orderingDraft.items = loadSourceItems(orderingDraft.target);
  }

  const moveItem = (itemId, delta) => {
    const list = [...orderingDraft.items];
    const idx = list.findIndex((i) => i.id === itemId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const [moved] = list.splice(idx, 1);
    list.splice(targetIdx, 0, moved);
    orderingDraft.items = list;
  };

  const getVisibleItems = () =>
    orderingDraft.target === 'products' && orderingDraft.productSearch.trim()
      ? orderingDraft.items.filter((i) =>
          i.title.toLowerCase().includes(orderingDraft.productSearch.trim().toLowerCase())
        )
      : orderingDraft.items;

  const countHeadingEl = el('h3', {
    className: 'text-sm font-bold text-slate-900 dark:text-white',
    text: '',
  });
  const sortableListSlot = el('div');

  const renderSortableListInto = () => {
    const visibleItems = getVisibleItems();
    countHeadingEl.textContent = isAr
      ? `العناصر القابلة للترتيب (${visibleItems.length})`
      : `Sortable Items (${visibleItems.length})`;
    if (visibleItems.length === 0) {
      sortableListSlot.replaceChildren(
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400 py-6 text-center',
          text: isAr ? 'لا توجد عناصر مطابقة في هذا القسم.' : 'No items found.',
        })
      );
      return;
    }
    sortableListSlot.replaceChildren(
      el(
        'div',
        { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
        ...visibleItems.map((item) => {
          const actualIdx = orderingDraft.items.findIndex((i) => i.id === item.id);
          return el(
            'div',
            { className: 'py-2.5 flex items-center justify-between gap-3' },
            el(
              'div',
              { className: 'flex items-center gap-3 min-w-0' },
              el('span', {
                className:
                  'w-8 h-8 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 font-mono-num font-bold text-xs text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center shrink-0',
                text: `#${actualIdx + 1}`,
              }),
              el(
                'div',
                { className: 'min-w-0' },
                el('p', {
                  className: 'text-xs font-bold text-slate-900 dark:text-white truncate',
                  text: item.title,
                }),
                el('p', {
                  className: 'text-[11px] text-slate-500 dark:text-slate-400 truncate',
                  text: item.sub,
                })
              )
            ),
            el(
              'div',
              { className: 'flex items-center gap-1.5 shrink-0' },
              el('button', {
                type: 'button',
                disabled: actualIdx <= 0,
                className:
                  'px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] hover:bg-[#0284C7] hover:text-white text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-35 cursor-pointer transition-colors',
                text: '▲',
                onClick: () => {
                  moveItem(item.id, -1);
                  renderSortableListInto();
                },
              }),
              el('button', {
                type: 'button',
                disabled: actualIdx >= orderingDraft.items.length - 1,
                className:
                  'px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] hover:bg-[#0284C7] hover:text-white text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-35 cursor-pointer transition-colors',
                text: '▼',
                onClick: () => {
                  moveItem(item.id, 1);
                  renderSortableListInto();
                },
              })
            )
          );
        })
      )
    );
  };

  renderSortableListInto();

  const subTabs = [
    { id: 'main', label: isAr ? 'الرئيسية' : 'Home Categories' },
    { id: 'subcategories', label: isAr ? 'التصنيفات الفرعية' : 'Subcategories' },
    { id: 'categories', label: isAr ? 'الأقسام' : 'All Categories' },
    { id: 'products', label: isAr ? 'المنتجات' : 'Products' },
    { id: 'payment_methods', label: isAr ? 'طرق الدفع' : 'Payment Methods' },
  ];

  return el(
    'div',
    { className: 'space-y-4' },
    // Header + Payment Methods Ordering shortcut button
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4 flex flex-wrap items-center justify-between gap-3',
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        ...subTabs.map((t) =>
          el('button', {
            type: 'button',
            className: `px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
              orderingDraft.target === t.id
                ? 'bg-[#0284C7] text-white'
                : 'border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800'
            }`,
            text: t.label,
            onClick: () => {
              orderingDraft.target = t.id;
              orderingDraft.items = loadSourceItems(t.id);
              orderingDraft.lastTarget = t.id;
              setState({});
            },
          })
        )
      ),
      el('button', {
        type: 'button',
        className:
          'px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
        text: isAr ? 'ترتيب طرق الدفع' : 'Order Payment Methods',
        onClick: () => {
          orderingDraft.target = 'payment_methods';
          orderingDraft.items = loadSourceItems('payment_methods');
          orderingDraft.lastTarget = 'payment_methods';
          setState({});
        },
      })
    ),

    // Product Search Bar when ordering products
    orderingDraft.target === 'products'
      ? el(
          'div',
          {
            className:
              'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4',
          },
          el('input', {
            type: 'search',
            value: orderingDraft.productSearch,
            placeholder: isAr ? 'البحث عن منتج بالاسم...' : 'Search product by name...',
            className:
              'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
            onInput: (e) => {
              orderingDraft.productSearch = e.target.value;
              renderSortableListInto();
            },
          })
        )
      : null,

    // Sortable items list + Save button
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
      },
      el(
        'div',
        { className: 'flex items-center justify-between gap-3' },
        countHeadingEl,
        el(
          'div',
          { className: 'flex items-center gap-2' },
          el('button', {
            type: 'button',
            className:
              'px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
            text: isAr ? 'إعادة تحميل' : 'Reset',
            onClick: () => {
              orderingDraft.items = loadSourceItems(orderingDraft.target);
              renderSortableListInto();
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer',
            text: isAr ? 'حفظ الترتيب' : 'Save Order',
            onClick: async () => {
              try {
                await apiFetch('/api/admin/ordering/save', {
                  method: 'POST',
                  body: {
                    target: orderingDraft.target,
                    ordered_ids: orderingDraft.items.map((i) => i.id),
                  },
                });
                showToast(isAr ? 'تم حفظ الترتيب بنجاح' : 'Order saved', 'success');
                orderingDraft.items = null;
                await loadAdminData();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        )
      ),

      sortableListSlot
    )
  );
}

// ==================== 4B. ADMIN SUB-ACCOUNTS & RBAC («حسابات الإدارة») ====================
export function renderSubAdminsTab() {
  const isAr = state.lang === 'ar';
  const admins = state.adminSubadmins || [];

  const fullNameIn = el('input', {
    type: 'text',
    required: true,
    placeholder: isAr ? 'الاسم الكامل' : 'Full Name',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const emailIn = el('input', {
    type: 'email',
    required: true,
    dir: 'ltr',
    placeholder: 'manager@jozefcard.com',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const usernameIn = el('input', {
    type: 'text',
    required: true,
    dir: 'ltr',
    placeholder: 'manager_1',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const passIn = el('input', {
    type: 'password',
    required: true,
    dir: 'ltr',
    placeholder: isAr ? 'كلمة المرور' : 'Password',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const confirmPassIn = el('input', {
    type: 'password',
    required: true,
    dir: 'ltr',
    placeholder: isAr ? 'تأكيد كلمة المرور' : 'Confirm Password',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const permCheckboxes = {};
  const permGrid = el(
    'div',
    { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5' },
    ...PERMISSION_META.map((p) => {
      const chk = el('input', { type: 'checkbox' });
      permCheckboxes[p.key] = chk;
      return el(
        'label',
        {
          className:
            'flex items-center gap-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
        },
        chk,
        el('span', { text: isAr ? p.label_ar : p.label_en })
      );
    })
  );

  return el(
    'div',
    { className: 'space-y-5' },
    // Add Admin Form
    el(
      'form',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
        onSubmit: async (e) => {
          e.preventDefault();
          const permissions = PERMISSION_META.filter((p) => permCheckboxes[p.key]?.checked).map(
            (p) => p.key
          );
          try {
            await apiFetch('/api/admin/subadmins', {
              method: 'POST',
              body: {
                full_name: fullNameIn.value.trim(),
                email: emailIn.value.trim(),
                username: usernameIn.value.trim(),
                password: passIn.value,
                confirm_password: confirmPassIn.value,
                permissions,
              },
            });
            showToast(isAr ? 'تمت إضافة المدير الجديد بصلاحياته' : 'Admin added', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el('h2', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'إضافة مدير جديد' : 'Add New Manager',
      }),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3' },
        fullNameIn,
        emailIn,
        usernameIn,
        passIn,
        confirmPassIn
      ),
      el(
        'div',
        { className: 'space-y-2' },
        el('p', {
          className: 'text-xs font-bold text-slate-700 dark:text-slate-200',
          text: isAr ? 'صلاحيات الوصول للأقسام:' : 'Section Permissions:',
        }),
        permGrid
      ),
      el('button', {
        type: 'submit',
        className:
          'px-5 py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
        text: isAr ? '+ إضافة مدير' : '+ Add Manager',
      })
    ),

    // Admin Team Table
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto',
      },
      el(
        'div',
        { className: 'p-4 border-b border-sky-100 dark:border-slate-800' },
        el('h3', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? `حسابات الإدارة (${admins.length})` : `Admin Accounts (${admins.length})`,
        })
      ),
      el(
        'div',
        { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
        ...admins.map((adm) => {
          const isEditingThis = subadminDraft.editingId === adm.id;
          const admPerms = Array.isArray(adm.admin_permissions) ? adm.admin_permissions : [];
          return el(
            'div',
            { className: 'p-4 space-y-3' },
            el(
              'div',
              { className: 'flex flex-col sm:flex-row sm:items-center justify-between gap-3' },
              el(
                'div',
                { className: 'space-y-1' },
                el(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2' },
                  el('span', {
                    className: 'text-sm font-bold text-slate-900 dark:text-white',
                    text: `${adm.full_name} (@${adm.username})`,
                  }),
                  adm.is_owner
                    ? el('span', {
                        className:
                          'px-2.5 py-0.5 rounded-lg bg-[#0284C7] text-white text-[10px] font-bold',
                        text: isAr ? 'مالك الموقع الأساسي' : 'Site Owner',
                      })
                    : el('span', {
                        className: `px-2.5 py-0.5 rounded-lg text-[10px] font-bold ${
                          adm.is_active
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                        }`,
                        text: adm.is_active ? (isAr ? 'نشط' : 'Active') : isAr ? 'معطّل' : 'Disabled',
                      })
                ),
                el('p', {
                  className: 'text-xs font-mono-num text-slate-500 dark:text-slate-400',
                  text: adm.email,
                }),
                el(
                  'div',
                  { className: 'flex flex-wrap gap-1 pt-1' },
                  ...(adm.is_owner
                    ? [
                        el('span', {
                          className:
                            'px-2 py-0.5 rounded-md bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-[#0284C7] dark:text-[#38BDF8] text-[10px] font-semibold',
                          text: isAr ? 'كامل الصلاحيات' : 'Full Permissions',
                        }),
                      ]
                    : admPerms.length > 0
                      ? admPerms.map((pk) => {
                          const meta = PERMISSION_META.find((m) => m.key === pk);
                          return el('span', {
                            className:
                              'px-2 py-0.5 rounded-md bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-semibold',
                            text: meta ? (isAr ? meta.label_ar : meta.label_en) : pk,
                          });
                        })
                      : [
                          el('span', {
                            className: 'text-[11px] text-amber-600 dark:text-amber-300',
                            text: isAr ? 'بدون صلاحيات محددة' : 'No permissions assigned',
                          }),
                        ])
                )
              ),

              !adm.is_owner
                ? el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-2 shrink-0' },
                    el('button', {
                      type: 'button',
                      className:
                        'px-3 py-1.5 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-[#0284C7] hover:text-white text-xs font-semibold cursor-pointer transition-colors',
                      text: isAr ? 'تعديل الصلاحيات' : 'Edit Permissions',
                      onClick: () => {
                        subadminDraft.editingId = isEditingThis ? null : adm.id;
                        subadminDraft.editPerms = [...admPerms];
                        setState({});
                      },
                    }),
                    el('button', {
                      type: 'button',
                      className:
                        'px-3 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer',
                      text: adm.is_active ? (isAr ? 'تعطيل' : 'Disable') : isAr ? 'تفعيل' : 'Enable',
                      onClick: async () => {
                        try {
                          await apiFetch(`/api/admin/subadmins/${adm.id}`, {
                            method: 'PATCH',
                            body: { is_active: !adm.is_active },
                          });
                          await loadAdminData();
                        } catch (err) {
                          showToast(err.message, 'error');
                        }
                      },
                    }),
                    el('button', {
                      type: 'button',
                      className:
                        'px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer',
                      text: isAr ? 'حذف' : 'Delete',
                      onClick: async () => {
                        try {
                          await apiFetch(`/api/admin/subadmins/${adm.id}`, { method: 'DELETE' });
                          showToast(isAr ? 'تم حذف حساب المدير' : 'Admin removed', 'success');
                          await loadAdminData();
                        } catch (err) {
                          showToast(err.message, 'error');
                        }
                      },
                    })
                  )
                : null
            ),

            isEditingThis
              ? el(
                  'div',
                  { className: 'rounded-xl bg-sky-50/70 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 p-3.5 space-y-3' },
                  el(
                    'div',
                    { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2' },
                    ...PERMISSION_META.map((pm) => {
                      const chk = el('input', {
                        type: 'checkbox',
                        checked: subadminDraft.editPerms.includes(pm.key),
                        onChange: (e) => {
                          if (e.target.checked) {
                            if (!subadminDraft.editPerms.includes(pm.key)) {
                              subadminDraft.editPerms.push(pm.key);
                            }
                          } else {
                            subadminDraft.editPerms = subadminDraft.editPerms.filter((k) => k !== pm.key);
                          }
                        },
                      });
                      return el(
                        'label',
                        { className: 'flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer' },
                        chk,
                        el('span', { text: isAr ? pm.label_ar : pm.label_en })
                      );
                    })
                  ),
                  el('button', {
                    type: 'button',
                    className:
                      'px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer',
                    text: isAr ? 'حفظ الصلاحيات' : 'Save Permissions',
                    onClick: async () => {
                      try {
                        await apiFetch(`/api/admin/subadmins/${adm.id}`, {
                          method: 'PATCH',
                          body: { permissions: subadminDraft.editPerms },
                        });
                        subadminDraft.editingId = null;
                        showToast(isAr ? 'تم تحديث الصلاحيات' : 'Permissions saved', 'success');
                        await loadAdminData();
                      } catch (err) {
                        showToast(err.message, 'error');
                      }
                    },
                  })
                )
              : null
          );
        })
      )
    )
  );
}
