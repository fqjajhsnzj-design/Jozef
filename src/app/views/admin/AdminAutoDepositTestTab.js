import { el } from '../../dom.js';
import { svgIcon } from '../../icons.js';
import { apiFetch, setState, showToast, state } from '../../state.js';

const uiDraft = {
  suiteMethodKey: 'preset:syriatel',
  suiteUserId: 0,
  simMethodKey: 'preset:syriatel',
  simUserId: 0,
  simRef: `SIM-${Date.now().toString().slice(-6)}`,
  simLocalAmount: '135000',
  simSender: '0933123456',
  simOutcomeMode: 'match',
  lastSuccessfulRef: '',
  clearReportsOnCleanup: false,
  runningSuite: false,
  runningSim: false,
  cleaning: false,
  togglingConfig: false,
  // Live Sam API Test state
  samMethodKey: '',
  samApiToken: '',
  samShowToken: false,
  samWallets: [],
  samWalletId: '',
  samProvider: 'syriatel',
  samCurrencyCode: 'SYP',
  samProbeRef: '',
  samProbeAmount: '',
  fetchingSamWallets: false,
  runningSamTest: false,
};

function formatUsd4(val) {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return '$0.00';
  const fixed = num.toFixed(4).replace(/\.?0+$/, '');
  return `$${fixed.includes('.') ? fixed : `${fixed}.00`}`;
}

function parseMethodSelection(key) {
  const str = String(key || 'preset:syriatel');
  if (str.startsWith('method:')) {
    const id = Number(str.slice(7));
    if (id > 0) return { method_id: id };
  }
  if (str === 'preset:shamcash') return { provider_preset: 'shamcash' };
  return { provider_preset: 'syriatel' };
}

function getSelectedMethodCurrency(key, methods) {
  const str = String(key || 'preset:syriatel');
  if (str.startsWith('method:')) {
    const id = Number(str.slice(7));
    const found = (methods || []).find((m) => Number(m.id) === id);
    if (found?.currency_code) return String(found.currency_code).toUpperCase();
  }
  if (str === 'preset:shamcash') return 'USD';
  return 'SYP';
}

function defaultAmountForCurrency(curr) {
  if (curr === 'SYP') return '135000';
  if (curr === 'USD') return '15';
  if (curr === 'SAR') return '50';
  if (curr === 'YER') return '5350';
  return '10';
}

function buildAuditGrid(audit, isAr) {
  const a = audit || {};
  const realUntouched = Number(a.realBalanceBefore || 0) === Number(a.realBalanceAfter || 0);
  const delta = Number(a.balanceAfter || 0) - Number(a.balanceBefore || 0);

  return el(
    'div',
    { className: 'space-y-2' },
    el(
      'div',
      { className: 'grid grid-cols-2 sm:grid-cols-5 gap-2' },
      el(
        'div',
        { className: 'rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/50 dark:bg-[#0B0F17] p-2.5' },
        el('p', { className: 'text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'التجريبي قبل' : 'Sandbox Before' }),
        el('p', { className: 'font-mono-num text-xs font-bold text-slate-900 dark:text-white mt-0.5', text: formatUsd4(a.balanceBefore) })
      ),
      el(
        'div',
        { className: 'rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/50 dark:bg-[#0B0F17] p-2.5' },
        el('p', { className: 'text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'المبلغ الإجمالي' : 'Gross Amount' }),
        el('p', { className: 'font-mono-num text-xs font-bold text-slate-900 dark:text-white mt-0.5', text: formatUsd4(a.grossAmountUsd) }),
        Number(a.localAmount || 0) > 0
          ? el('p', {
              dir: 'ltr',
              className: 'font-mono-num text-[10px] text-slate-500 dark:text-slate-400',
              text: `${a.localAmount} ${a.currency || 'USD'}`,
            })
          : null
      ),
      el(
        'div',
        { className: 'rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/50 dark:bg-[#0B0F17] p-2.5' },
        el('p', {
          className: 'text-[10px] text-slate-500 dark:text-slate-400',
          text: isAr ? `العمولة (${Number(a.feePercent || 0)}%)` : `Fee (${Number(a.feePercent || 0)}%)`,
        }),
        el('p', {
          className: 'font-mono-num text-xs font-bold text-amber-700 dark:text-amber-300 mt-0.5',
          text: `-${formatUsd4(a.feeAmountUsd)}`,
        })
      ),
      el(
        'div',
        { className: 'rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/50 dark:bg-[#0B0F17] p-2.5' },
        el('p', { className: 'text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'الصافي المضاف' : 'Net Credited' }),
        el('p', {
          className: `font-mono-num text-xs font-bold mt-0.5 ${
            delta > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-300'
          }`,
          text: `+${formatUsd4(delta > 0 ? delta : a.totalCreditUsd)}`,
        })
      ),
      el(
        'div',
        { className: 'rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/50 dark:bg-[#0B0F17] p-2.5' },
        el('p', { className: 'text-[10px] text-slate-500 dark:text-slate-400', text: isAr ? 'التجريبي بعد' : 'Sandbox After' }),
        el('p', { className: 'font-mono-num text-xs font-bold text-[#0284C7] dark:text-[#38BDF8] mt-0.5', text: formatUsd4(a.balanceAfter) })
      )
    ),
    el(
      'div',
      {
        className: `rounded-xl border px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] ${
          realUntouched
            ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
            : 'border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
        }`,
      },
      el('span', {
        className: 'font-semibold',
        text: realUntouched
          ? isAr
            ? 'الرصيد الحقيقي للمستخدم معزول ولم يتأثر إطلاقاً ✓'
            : 'Real user balance remained untouched ✓'
          : isAr
            ? 'تحذير: تغير الرصيد الحقيقي!'
            : 'Warning: Real balance changed!',
      }),
      el('span', {
        dir: 'ltr',
        className: 'font-mono-num font-bold',
        text: `${formatUsd4(a.realBalanceBefore)} → ${formatUsd4(a.realBalanceAfter)}`,
      })
    )
  );
}

export function renderAutoDepositTestTab() {
  const isAr = state.lang === 'ar';
  const bundle = state.adminAutoDepositSandbox || {};
  const cfg = bundle.config || { enabled: false, env_forced: false, env_locked: false, is_production: false, updated_at: '' };
  const stats = bundle.stats || {
    test_deposits_count: 0,
    test_wallet_tx_count: 0,
    test_locks_count: 0,
    total_sandbox_balance_usd: 0,
    test_runs_count: 0,
  };
  const testRuns = Array.isArray(bundle.test_runs) ? bundle.test_runs : [];
  const methods = Array.isArray(bundle.payment_methods) ? bundle.payment_methods : [];
  const users = Array.isArray(bundle.users) && bundle.users.length > 0 ? bundle.users : state.adminUsers || [];
  const recentTestDeposits = Array.isArray(bundle.recent_test_deposits) ? bundle.recent_test_deposits : [];

  if ((!uiDraft.suiteUserId || !users.some((u) => Number(u.id) === Number(uiDraft.suiteUserId))) && users.length > 0) {
    uiDraft.suiteUserId = Number(users[0].id);
  }
  if ((!uiDraft.simUserId || !users.some((u) => Number(u.id) === Number(uiDraft.simUserId))) && users.length > 0) {
    uiDraft.simUserId = Number(users[0].id);
  }
  const autoMethods = methods.filter((m) => String(m.deposit_type || '').toLowerCase() === 'automatic');
  if (!uiDraft.samMethodKey) {
    const preferredAuto = autoMethods.find((m) => Number(m.is_active ?? 1) === 1) || autoMethods[0];
    if (preferredAuto) {
      uiDraft.samMethodKey = `method:${preferredAuto.id}`;
      if (!uiDraft.samWalletId && preferredAuto.sam_wallet_id) {
        uiDraft.samWalletId = String(preferredAuto.sam_wallet_id);
      }
      if (preferredAuto.sam_provider) {
        uiDraft.samProvider = String(preferredAuto.sam_provider).toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
      }
      if (preferredAuto.currency_code) {
        uiDraft.samCurrencyCode = String(preferredAuto.currency_code).toUpperCase();
      }
    } else {
      uiDraft.samMethodKey = 'preset:syriatel';
    }
  }

  const updateBundle = (payload, extras = {}) => {
    setState({
      adminAutoDepositSandbox: {
        ...state.adminAutoDepositSandbox,
        config: payload?.config || state.adminAutoDepositSandbox?.config || cfg,
        stats: payload?.stats || state.adminAutoDepositSandbox?.stats || stats,
        test_runs: Array.isArray(payload?.test_runs) ? payload.test_runs : testRuns,
        payment_methods: Array.isArray(payload?.payment_methods) ? payload.payment_methods : methods,
        users: Array.isArray(payload?.users) ? payload.users : users,
        recent_test_deposits: Array.isArray(payload?.recent_test_deposits)
          ? payload.recent_test_deposits
          : recentTestDeposits,
        ...extras,
      },
    });
  };

  const refreshSandbox = async () => {
    try {
      const fresh = await apiFetch('/api/admin/auto-deposit-sandbox', { silent: true });
      updateBundle(fresh);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const toggleDryRunMode = async (targetEnabled) => {
    if (uiDraft.togglingConfig) return;
    uiDraft.togglingConfig = true;
    setState({});
    try {
      const res = await apiFetch('/api/admin/auto-deposit-sandbox/config', {
        method: 'PATCH',
        body: { enabled: Boolean(targetEnabled) },
      });
      updateBundle({ config: res.config, stats: res.stats });
      showToast(
        res.config?.enabled
          ? isAr
            ? 'تم تفعيل وضع المحاكاة الآمن (DRY-RUN)'
            : 'DRY-RUN Sandbox Mode enabled'
          : isAr
            ? 'تم إيقاف وضع المحاكاة والعودة للوضع القياسي'
            : 'DRY-RUN Sandbox Mode disabled',
        'success'
      );
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      uiDraft.togglingConfig = false;
      setState({});
    }
  };

  const renderMethodOptions = () => [
    el('option', {
      value: 'preset:syriatel',
      text: isAr ? 'سيريتل كاش — قالب محاكاة تلقائي (SYP · عمولة 2%)' : 'Syriatel Cash — Sandbox Preset (SYP · 2% fee)',
    }),
    el('option', {
      value: 'preset:shamcash',
      text: isAr ? 'شام كاش — قالب محاكاة تلقائي (USD · عمولة 1.5%)' : 'Sham Cash — Sandbox Preset (USD · 1.5% fee)',
    }),
    ...methods.map((m) =>
      el('option', {
        value: `method:${m.id}`,
        text: `${isAr ? m.name_ar : m.name_en || m.name_ar} (${m.currency_code || 'USD'} · ${m.deposit_type === 'automatic' ? (isAr ? 'تلقائي' : 'Auto') : (isAr ? 'يدوي' : 'Manual')} · ${Number(m.fee_percent || 0)}%)`,
      })
    ),
  ];

  const renderUserOptions = () =>
    users.map((u) =>
      el('option', {
        value: String(u.id),
        text: `${u.full_name || u.username} (@${u.username}) · ${isAr ? 'حقيقي:' : 'Real:'} $${Number(u.balance_usd || 0).toFixed(2)} | ${isAr ? 'تجريبي:' : 'Sandbox:'} $${Number(u.sandbox_balance_usd || 0).toFixed(2)}`,
      })
    );

  // ==================== 1. LOUD SANDBOX WARNING BANNER ====================
  const warningBanner = cfg.enabled
    ? el(
        'div',
        {
          className:
            'rounded-2xl border-2 border-amber-400 dark:border-amber-600 bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 dark:from-amber-950/50 dark:via-orange-950/30 dark:to-amber-950/50 p-4 sm:p-5 shadow-sm',
        },
        el(
          'div',
          { className: 'flex flex-col lg:flex-row lg:items-center justify-between gap-4' },
          el(
            'div',
            { className: 'flex items-start gap-3' },
            el(
              'div',
              { className: 'w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-xs' },
              svgIcon('alert', 'w-5 h-5')
            ),
            el(
              'div',
              { className: 'space-y-1' },
              el('p', {
                className: 'text-sm font-extrabold text-amber-950 dark:text-amber-200',
                text: isAr
                  ? 'تحذير: وضع المحاكاة والاختبار الآمن (DRY-RUN / Sandbox) مفعّل حالياً!'
                  : 'WARNING: DRY-RUN / Sandbox Simulation Mode is ACTIVE!',
              }),
              el('p', {
                className: 'text-xs leading-relaxed text-amber-900 dark:text-amber-300',
                text: isAr
                  ? 'جميع عمليات المحاكاة تمر بنفس خط التحقق وحساب العمولات ومنع التكرار الفعلي، دون إرسال أي حوالة مالية حقيقية أو تعديل الأرصدة الحقيقية (يُضاف الرصيد للخانة التجريبية المعزولة sandbox_balance_usd فقط بوسم is_test = 1).'
                  : 'Simulated deposits execute the full real validation, commission, and idempotency pipeline with zero real transfers. Credits go strictly to isolated sandbox_balance_usd with is_test = 1.',
              }),
              cfg.env_forced
                ? el('p', {
                    className: 'text-[11px] font-bold text-rose-700 dark:text-rose-300',
                    text: isAr
                      ? 'ملاحظة: الوضع مفروض عبر متغير البيئة AUTO_DEPOSIT_SIMULATION_MODE=1.'
                      : 'Note: Forced via environment variable AUTO_DEPOSIT_SIMULATION_MODE=1.',
                  })
                : null
            )
          ),
          !cfg.env_forced
            ? el(
                'button',
                {
                  type: 'button',
                  disabled: uiDraft.togglingConfig,
                  className:
                    'px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 transition-colors disabled:opacity-60',
                  text: uiDraft.togglingConfig
                    ? isAr ? 'جاري التحديث...' : 'Updating...'
                    : isAr ? 'إيقاف وضع المحاكاة (DRY-RUN OFF)' : 'Disable DRY-RUN Mode',
                  onClick: () => toggleDryRunMode(false),
                }
              )
            : null
        )
      )
    : el(
        'div',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 sm:p-5 shadow-sm',
        },
        el(
          'div',
          { className: 'flex flex-col lg:flex-row lg:items-center justify-between gap-4' },
          el(
            'div',
            { className: 'flex items-start gap-3' },
            el(
              'div',
              { className: 'w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0' },
              svgIcon('shield', 'w-5 h-5')
            ),
            el(
              'div',
              { className: 'space-y-1' },
              el('p', {
                className: 'text-sm font-bold text-slate-900 dark:text-white',
                text: cfg.env_locked
                  ? isAr
                    ? 'وضع المحاكاة مقفل أمنياً في البيئة (AUTO_DEPOSIT_SIMULATION_LOCKED=1)'
                    : 'Simulation Mode is Environment-Locked (AUTO_DEPOSIT_SIMULATION_LOCKED=1)'
                  : isAr
                    ? 'بيئة الإنتاج نظيفة — وضع المحاكاة (DRY-RUN) متوقف افتراضياً'
                    : 'Production Safe — DRY-RUN Simulation Mode is OFF by default',
              }),
              el('p', {
                className: 'text-xs text-slate-600 dark:text-slate-300',
                text: isAr
                  ? 'يمكنك تشغيل حزمة الاختبارات الـ 4 المعزولة في أي وقت، أو تفعيل وضع DRY-RUN لإجراء اختبارات مخصصة خطوة بخطوة قبل اعتماد بوابات سيريتل كاش وشام كاش.'
                  : 'Run the isolated 4-scenario verification suite anytime, or enable DRY-RUN to simulate custom single events safely.',
              })
            )
          ),
          el(
            'div',
            { className: 'flex flex-wrap items-center gap-2 shrink-0' },
            !cfg.env_locked
              ? el('button', {
                  type: 'button',
                  disabled: uiDraft.togglingConfig,
                  className:
                    'px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors disabled:opacity-60 shadow-xs',
                  text: uiDraft.togglingConfig
                    ? isAr ? 'جاري التفعيل...' : 'Enabling...'
                    : isAr ? 'تفعيل وضع المحاكاة (DRY-RUN ON)' : 'Enable DRY-RUN Mode',
                  onClick: () => toggleDryRunMode(true),
                })
              : null,
            el('button', {
              type: 'button',
              className:
                'px-3.5 py-2.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap',
              text: isAr ? 'تحديث البيانات' : 'Refresh',
              onClick: refreshSandbox,
            })
          )
        )
      );

  // ==================== 2. KPI CARDS & CLEANUP BAR ====================
  const clearRunsCb = el('input', {
    type: 'checkbox',
    checked: Boolean(uiDraft.clearReportsOnCleanup),
    className: 'w-4 h-4 accent-rose-600 cursor-pointer',
    onChange: (e) => {
      uiDraft.clearReportsOnCleanup = Boolean(e.target.checked);
    },
  });

  const kpiSection = el(
    'div',
    { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3' },
    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-sm space-y-1' },
      el('p', { className: 'text-[11px] font-semibold text-slate-500 dark:text-slate-400', text: isAr ? 'حالة وضع المحاكاة' : 'Simulation Mode' }),
      el('p', {
        className: `text-base font-extrabold ${
          cfg.enabled ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'
        }`,
        text: cfg.enabled
          ? isAr ? 'مفعّل (DRY-RUN)' : 'Active (DRY-RUN)'
          : cfg.env_locked
            ? isAr ? 'مقفل في الإنتاج' : 'Locked in Env'
            : isAr ? 'متوقف (إنتاج آمن)' : 'Off (Prod Safe)',
      })
    ),
    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-sm space-y-1' },
      el('p', { className: 'text-[11px] font-semibold text-slate-500 dark:text-slate-400', text: isAr ? 'الرصيد التجريبي المعزول' : 'Isolated Sandbox Balance' }),
      el('p', {
        dir: 'ltr',
        className: 'text-base font-extrabold font-mono-num text-[#0284C7] dark:text-[#38BDF8]',
        text: formatUsd4(stats.total_sandbox_balance_usd),
      })
    ),
    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-sm space-y-1' },
      el('p', { className: 'text-[11px] font-semibold text-slate-500 dark:text-slate-400', text: isAr ? 'سجلات الاختبار (is_test=1)' : 'Test Records (is_test=1)' }),
      el('p', {
        className: 'text-base font-extrabold font-mono-num text-slate-900 dark:text-white',
        text: isAr
          ? `${stats.test_deposits_count || 0} إيداع · ${stats.test_locks_count || 0} قفل مرجع`
          : `${stats.test_deposits_count || 0} deposits · ${stats.test_locks_count || 0} locks`,
      })
    ),
    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-sm flex flex-col justify-between gap-2' },
      el(
        'div',
        { className: 'flex items-center justify-between gap-2' },
        el('span', { className: 'text-[11px] font-semibold text-slate-500 dark:text-slate-400', text: isAr ? 'تنظيف بيانات الاختبار' : 'Cleanup Test Data' }),
        el('span', { className: 'font-mono-num text-xs font-bold text-slate-700 dark:text-slate-200', text: `${stats.test_runs_count || 0} ${isAr ? 'تقرير' : 'runs'}` })
      ),
      el(
        'label',
        { className: 'flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer' },
        clearRunsCb,
        el('span', { text: isAr ? 'حذف تقارير الفحص أيضاً' : 'Also clear saved reports' })
      ),
      el('button', {
        type: 'button',
        disabled: uiDraft.cleaning,
        className:
          'w-full px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer transition-colors disabled:opacity-60',
        text: uiDraft.cleaning
          ? isAr ? 'جاري التنظيف...' : 'Cleaning...'
          : isAr ? 'تنظيف وتصفير بيانات الاختبار' : 'Cleanup Sandbox Data',
        onClick: async () => {
          uiDraft.cleaning = true;
          setState({});
          try {
            const q = uiDraft.clearReportsOnCleanup ? '?clear_reports=1' : '';
            const res = await apiFetch(`/api/admin/auto-deposit-sandbox/cleanup${q}`, {
              method: 'DELETE',
            });
            updateBundle(res, {
              ...(uiDraft.clearReportsOnCleanup ? { lastReport: null, selectedRunId: null } : {}),
              lastSimResult: null,
            });
            showToast(
              isAr
                ? `تم حذف ${res.cleanup?.deleted_deposits || 0} إيداع اختبار وتصفير الأرصدة التجريبية`
                : `Cleaned up ${res.cleanup?.deleted_deposits || 0} test deposits`,
              'success'
            );
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            uiDraft.cleaning = false;
            setState({});
          }
        },
      })
    )
  );

  // ==================== 3. ONE-CLICK AUTOMATED 4-SCENARIO SUITE ====================
  const suiteMethodSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        uiDraft.suiteMethodKey = e.target.value;
      },
    },
    ...renderMethodOptions()
  );
  suiteMethodSelect.value = uiDraft.suiteMethodKey;

  const suiteUserSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        uiDraft.suiteUserId = Number(e.target.value || 0);
      },
    },
    ...renderUserOptions()
  );
  if (uiDraft.suiteUserId) suiteUserSelect.value = String(uiDraft.suiteUserId);

  const suiteRunnerCard = el(
    'div',
    { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 shadow-sm space-y-4' },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3 border-b border-sky-100 dark:border-slate-800 pb-3' },
      el(
        'div',
        { className: 'space-y-0.5' },
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? '1. تشغيل سيناريوهات الاختبار التلقائية (بضغطة زر)' : '1. One-Click Automated 4-Scenario Test Suite',
        }),
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400',
          text: isAr
            ? 'يختبر تلقائياً: (1) إيداع ناجح + عمولة، (2) منع التكرار 409، (3) المبالغ العشرية والحد الأدنى، (4) رفض العملة/المرجع المخالف والحقول الناقصة.'
            : 'Automatically verifies: (1) New valid deposit + fee, (2) 409 duplicate check, (3) decimal & min limits, (4) invalid/mismatched payload rejection.',
        })
      ),
      el('button', {
        type: 'button',
        disabled: uiDraft.runningSuite || cfg.env_locked,
        className:
          'px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer whitespace-nowrap transition-opacity disabled:opacity-60 shadow-sm',
        text: uiDraft.runningSuite
          ? isAr ? 'جاري تشغيل السيناريوهات...' : 'Running Test Suite...'
          : isAr ? 'تشغيل الاختبارات الـ 4 الآن' : 'Run All 4 Scenarios Now',
        onClick: async () => {
          uiDraft.runningSuite = true;
          setState({});
          try {
            const methodParams = parseMethodSelection(suiteMethodSelect.value);
            const hasSamCredentials = Boolean(
              uiDraft.samApiToken.trim() ||
                uiDraft.samWalletId.trim() ||
                (methodParams.method_id &&
                  methods.some((m) => Number(m.id) === Number(methodParams.method_id) && (m.has_sam_token || m.sam_wallet_id)))
            );
            const res = await apiFetch('/api/admin/auto-deposit-sandbox/run-suite', {
              method: 'POST',
              body: {
                target_user_id: Number(suiteUserSelect.value || uiDraft.suiteUserId || state.user?.id),
                ...methodParams,
                ...(uiDraft.samApiToken.trim() ? { sam_api_token: uiDraft.samApiToken.trim() } : {}),
                ...(uiDraft.samWalletId.trim() ? { sam_wallet_id: uiDraft.samWalletId.trim() } : {}),
                ...(hasSamCredentials ? { include_live_sam: true } : {}),
              },
            });
            updateBundle(res, {
              lastReport: res.report,
              selectedRunId: res.report?.run_id || null,
              ...(res.sam_live_check ? { samLiveReport: res.sam_live_check } : {}),
            });
            showToast(
              res.report?.overall_status === 'passed'
                ? isAr
                  ? `نجحت جميع السيناريوهات (${res.report.passed_count}/${res.report.steps?.length || 4})`
                  : `All scenarios passed (${res.report.passed_count}/${res.report.steps?.length || 4})`
                : isAr
                  ? `فشل ${res.report?.failed_count || 1} سيناريو — راجع التقرير`
                  : `${res.report?.failed_count || 1} scenario(s) failed`,
              res.report?.overall_status === 'passed' ? 'success' : 'error'
            );
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            uiDraft.runningSuite = false;
            setState({});
          }
        },
      })
    ),
    el(
      'div',
      { className: 'grid grid-cols-1 md:grid-cols-2 gap-3' },
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'بوابة/طريقة الإيداع للاختبار' : 'Deposit Method / Preset' }),
        suiteMethodSelect
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'الحساب المستهدف للاختبار (يُضاف لرصيده التجريبي فقط)' : 'Target Test Account (Sandbox Balance Only)' }),
        suiteUserSelect
      )
    )
  );

  // ==================== 4. CUSTOM SINGLE-EVENT SIMULATOR ====================
  const simSelectedCurr = getSelectedMethodCurrency(uiDraft.simMethodKey, methods);
  const simMethodSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        uiDraft.simMethodKey = e.target.value;
        const nextCurr = getSelectedMethodCurrency(uiDraft.simMethodKey, methods);
        uiDraft.simLocalAmount = defaultAmountForCurrency(nextCurr);
        uiDraft.simSender = uiDraft.simMethodKey.includes('shamcash') ? 'sham_sender_demo' : '0933123456';
        setState({});
      },
    },
    ...renderMethodOptions()
  );
  simMethodSelect.value = uiDraft.simMethodKey;

  const simUserSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        uiDraft.simUserId = Number(e.target.value || 0);
      },
    },
    ...renderUserOptions()
  );
  if (uiDraft.simUserId) simUserSelect.value = String(uiDraft.simUserId);

  const simRefInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: uiDraft.simRef,
    placeholder: 'SIM-600624481852',
    className:
      'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    onInput: (e) => {
      uiDraft.simRef = e.target.value;
    },
  });

  const simAmountInput = el('input', {
    type: 'number',
    step: 'any',
    dir: 'ltr',
    value: uiDraft.simLocalAmount,
    placeholder: defaultAmountForCurrency(simSelectedCurr),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    onInput: (e) => {
      uiDraft.simLocalAmount = e.target.value;
    },
  });

  const simSenderInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: uiDraft.simSender,
    placeholder: '0933123456',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    onInput: (e) => {
      uiDraft.simSender = e.target.value;
    },
  });

  const simOutcomeSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        uiDraft.simOutcomeMode = e.target.value;
      },
    },
    el('option', { value: 'match', text: isAr ? 'تحويل وارد مطابق (نجاح متوقع)' : 'Matching Incoming Transfer (Expect PASS)' }),
    el('option', { value: 'missing_ref', text: isAr ? 'مرجع غير موجود بالمحفظة (TX_REF_NOT_FOUND)' : 'Missing Ref in Wallet (TX_REF_NOT_FOUND)' }),
    el('option', { value: 'amount_mismatch', text: isAr ? 'مبلغ مختلف عن المحوّل (AMOUNT_MISMATCH)' : 'Amount Mismatch (AMOUNT_MISMATCH)' }),
    el('option', { value: 'currency_mismatch', text: isAr ? 'عملة مخالفة للوسيلة (CURRENCY_MISMATCH)' : 'Currency Mismatch (CURRENCY_MISMATCH)' }),
    el('option', { value: 'outgoing_dir', text: isAr ? 'حوالة صادرة وليست واردة (DIRECTION_NOT_INCOMING)' : 'Outgoing Direction (DIRECTION_NOT_INCOMING)' })
  );
  simOutcomeSelect.value = uiDraft.simOutcomeMode;

  const runCustomSimulation = async (overrideRef, overrideOutcome) => {
    if (uiDraft.runningSim) return;
    uiDraft.runningSim = true;
    setState({});
    const usedRef = (overrideRef !== undefined ? overrideRef : simRefInput.value).trim();
    const usedOutcome = overrideOutcome || simOutcomeSelect.value;
    const methodParams = parseMethodSelection(simMethodSelect.value);
    const body = {
      target_user_id: Number(simUserSelect.value || uiDraft.simUserId || state.user?.id),
      ...methodParams,
      reference_code: usedRef,
      local_amount: Number(simAmountInput.value || 0),
      sender: simSenderInput.value.trim(),
      outcome_mode: usedOutcome,
    };

    try {
      const res = await apiFetch('/api/admin/auto-deposit-sandbox/simulate', {
        method: 'POST',
        body,
      });
      uiDraft.lastSuccessfulRef = usedRef;
      updateBundle(res, { lastSimResult: res });
      showToast(
        isAr ? `تمت المحاكاة بنجاح: +${formatUsd4(res.audit?.totalCreditUsd)}` : `Simulated credit: +${formatUsd4(res.audit?.totalCreditUsd)}`,
        'success'
      );
    } catch (err) {
      const payload = err?.data || {};
      const simRes = {
        ok: false,
        status: err?.status || payload.status || 400,
        code: payload.code || 'REJECTED',
        message: payload.message || payload.error || err.message,
        reasonText: payload.reasonText || payload.error || err.message,
        audit: payload.audit || null,
      };
      updateBundle(payload, { lastSimResult: simRes });
      showToast(`${simRes.code}: ${simRes.reasonText}`, 'error');
    } finally {
      uiDraft.runningSim = false;
      setState({});
    }
  };

  const lastSim = bundle.lastSimResult;
  const customSimCard = el(
    'div',
    { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 shadow-sm space-y-4' },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-2 border-b border-sky-100 dark:border-slate-800 pb-3' },
      el(
        'div',
        {},
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? '2. محاكي إيداع فردي مخصص (حدث تجريبي يدوي)' : '2. Custom Single-Deposit Event Simulator',
        }),
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400',
          text: isAr
            ? 'أرسل حدث إيداع مخصص بالمبلغ والمرجع والمرسل لاختبار النجاح، التكرار، أو رفض الأخطاء يدوياً.'
            : 'Simulate an individual deposit event with custom amount, reference, sender, and expected wallet state.',
        })
      ),
      !cfg.enabled && !cfg.env_locked
        ? el('button', {
            type: 'button',
            className: 'px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap',
            text: isAr ? 'تفعيل DRY-RUN للمحاكاة اليدوية' : 'Enable DRY-RUN First',
            onClick: () => toggleDryRunMode(true),
          })
        : null
    ),
    el(
      'div',
      { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3' },
      el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'طريقة الإيداع' : 'Method' }), simMethodSelect),
      el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'المستخدم المستهدف' : 'Target User' }), simUserSelect),
      el('div', { className: 'space-y-1' }, el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'سيناريو المحفظة المحاكى' : 'Simulated Wallet Behavior' }), simOutcomeSelect),
      el(
        'div',
        { className: 'space-y-1 sm:col-span-2 lg:col-span-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'رقم العملية / المرجع' : 'Transaction Reference' }),
        el(
          'div',
          { className: 'flex items-center gap-1.5' },
          simRefInput,
          el('button', {
            type: 'button',
            className:
              'px-2.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-[11px] font-bold text-[#0284C7] dark:text-[#38BDF8] hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap',
            text: isAr ? 'جديد' : 'New',
            onClick: () => {
              uiDraft.simRef = `SIM-${Math.floor(100000 + Math.random() * 899999)}`;
              simRefInput.value = uiDraft.simRef;
            },
          })
        )
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? `المبلغ (${simSelectedCurr})` : `Amount (${simSelectedCurr})` }),
        simAmountInput
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'رقم / حساب المرسل' : 'Sender Phone / Account' }),
        simSenderInput
      )
    ),
    el(
      'div',
      { className: 'flex flex-wrap items-center gap-2' },
      el('button', {
        type: 'button',
        disabled: uiDraft.runningSim || !cfg.enabled,
        className:
          'px-5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50 transition-colors',
        text: uiDraft.runningSim ? (isAr ? 'جاري المحاكاة...' : 'Simulating...') : (isAr ? 'إرسال حدث المحاكاة الآن' : 'Send Simulated Deposit'),
        onClick: () => runCustomSimulation(),
      }),
      uiDraft.lastSuccessfulRef
        ? el('button', {
            type: 'button',
            disabled: uiDraft.runningSim || !cfg.enabled,
            className:
              'px-4 py-2 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50 transition-colors',
            text: isAr
              ? `إعادة إرسال (${uiDraft.lastSuccessfulRef}) لاختبار منع التكرار`
              : `Replay (${uiDraft.lastSuccessfulRef}) to Test Duplicate Lock`,
            onClick: () => {
              uiDraft.simRef = uiDraft.lastSuccessfulRef;
              simRefInput.value = uiDraft.lastSuccessfulRef;
              runCustomSimulation(uiDraft.lastSuccessfulRef, 'match');
            },
          })
        : null
    ),
    lastSim
      ? el(
          'div',
          {
            className: `rounded-xl border p-3.5 space-y-3 ${
              lastSim.ok
                ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20'
                : 'border-rose-200 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/20'
            }`,
          },
          el(
            'div',
            { className: 'flex flex-wrap items-center justify-between gap-2' },
            el('span', {
              className: `px-2.5 py-0.5 rounded-lg text-[11px] font-extrabold ${
                lastSim.ok
                  ? 'bg-emerald-600 text-white'
                  : 'bg-rose-600 text-white'
              }`,
              text: `${lastSim.ok ? 'ACCEPTED (201)' : `REJECTED (${lastSim.status || 400})`} · ${lastSim.code || ''}`,
            }),
            el('span', {
              className: 'text-xs font-bold text-slate-800 dark:text-slate-100',
              text: lastSim.reasonText || lastSim.message || '',
            })
          ),
          lastSim.audit ? buildAuditGrid(lastSim.audit, isAr) : null
        )
      : null
  );

  // ==================== 5. STRUCTURED STEP-BY-STEP REPORT VIEWER ====================
  const activeReport =
    bundle.lastReport ||
    (bundle.selectedRunId ? testRuns.find((r) => Number(r.run_id) === Number(bundle.selectedRunId)) : null) ||
    testRuns[0] ||
    null;

  const reportCard = el(
    'div',
    { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 shadow-sm space-y-4' },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3 border-b border-sky-100 dark:border-slate-800 pb-3' },
      el('h2', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? '3. تقرير نتائج الاختبار التفصيلي (خطوة بخطوة)' : '3. Step-by-Step Test Verification Report',
      }),
      testRuns.length > 0
        ? el(
            'div',
            { className: 'flex flex-wrap items-center gap-1.5' },
            ...testRuns.slice(0, 6).map((r) => {
              const isSelected = activeReport && Number(activeReport.run_id) === Number(r.run_id);
              const passed = r.overall_status === 'passed';
              return el('button', {
                type: 'button',
                className: `px-2.5 py-1 rounded-lg text-[11px] font-mono-num font-bold cursor-pointer border transition-colors ${
                  isSelected
                    ? 'bg-[#0284C7] text-white border-[#0284C7]'
                    : passed
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : 'bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                }`,
                text: `#${r.run_id} (${r.passed_count}/${(r.steps || []).length})`,
                onClick: () =>
                  setState({
                    adminAutoDepositSandbox: {
                      ...state.adminAutoDepositSandbox,
                      lastReport: r,
                      selectedRunId: r.run_id,
                    },
                  }),
              });
            })
          )
        : null
    ),
    !activeReport
      ? el('p', {
          className: 'py-8 text-center text-xs text-slate-500 dark:text-slate-400',
          text: isAr
            ? 'لا يوجد تقرير فحص حتى الآن. اضغط على «تشغيل الاختبارات الـ 4 الآن» لبدء الفحص وعرض النتائج التفصيلية.'
            : 'No test run yet. Click "Run All 4 Scenarios Now" to generate a detailed verification report.',
        })
      : el(
          'div',
          { className: 'space-y-4' },
          // Summary Banner
          el(
            'div',
            {
              className: `rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                activeReport.overall_status === 'passed'
                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30'
                  : 'border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30'
              }`,
            },
            el(
              'div',
              { className: 'flex flex-wrap items-center gap-2.5' },
              el('span', {
                className: `px-3 py-1 rounded-lg text-xs font-extrabold ${
                  activeReport.overall_status === 'passed' ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
                }`,
                text: activeReport.overall_status === 'passed' ? 'PASS' : 'FAIL',
              }),
              el(
                'div',
                { className: 'space-y-0.5' },
                el('p', {
                  className: 'text-xs font-bold text-slate-900 dark:text-white',
                  text: `${activeReport.method_name || activeReport.provider} · @${activeReport.target_username || ''}`,
                }),
                el('p', {
                  dir: 'ltr',
                  className: 'text-[11px] font-mono-num text-slate-600 dark:text-slate-300',
                  text: `Run #${activeReport.run_id} · Passed ${activeReport.passed_count} / Failed ${activeReport.failed_count} · ${activeReport.duration_ms}ms · ${activeReport.created_at}`,
                })
              )
            )
          ),

          // Step Cards
          ...(activeReport.steps || []).map((step) =>
            el(
              'div',
              {
                className: `rounded-2xl border p-4 space-y-3 ${
                  step.passed
                    ? 'border-sky-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17]'
                    : 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20'
                }`,
              },
              el(
                'div',
                { className: 'flex flex-wrap items-center justify-between gap-2' },
                el(
                  'div',
                  { className: 'flex items-center gap-2' },
                  el('span', {
                    className: `px-2.5 py-0.5 rounded-lg text-[11px] font-extrabold ${
                      step.passed ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
                    }`,
                    text: step.passed ? 'PASS ✓' : 'FAIL ✕',
                  }),
                  el('h3', {
                    className: 'text-xs sm:text-sm font-bold text-slate-900 dark:text-white',
                    text: isAr ? step.name_ar : step.name_en,
                  })
                ),
                el('span', {
                  dir: 'ltr',
                  className: 'font-mono-num text-[11px] text-slate-500 dark:text-slate-400',
                  text: `${step.duration_ms || 0} ms`,
                })
              ),

              el('p', {
                className: `text-xs font-medium ${
                  step.passed ? 'text-slate-700 dark:text-slate-200' : 'text-rose-700 dark:text-rose-300'
                }`,
                text: step.reason || '',
              }),

              // Inputs used
              step.inputs
                ? el(
                    'div',
                    { className: 'rounded-xl bg-sky-50/60 dark:bg-[#111827] border border-sky-100 dark:border-slate-800 px-3 py-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px]' },
                    ...Object.entries(step.inputs).map(([k, v]) =>
                      el(
                        'span',
                        { className: 'text-slate-600 dark:text-slate-300' },
                        el('span', { className: 'font-semibold text-slate-500 dark:text-slate-400', text: `${k}: ` }),
                        el('span', { dir: 'ltr', className: 'font-mono-num font-bold text-slate-900 dark:text-white', text: String(v ?? '—') })
                      )
                    )
                  )
                : null,

              // Balance & Fee Audit
              step.audit ? buildAuditGrid(step.audit, isAr) : null,

              // Assertions
              Array.isArray(step.assertions) && step.assertions.length > 0
                ? el(
                    'div',
                    { className: 'space-y-1 pt-1' },
                    ...step.assertions.map((asrt) =>
                      el(
                        'div',
                        {
                          className: `rounded-lg px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] border ${
                            asrt.passed
                              ? 'border-emerald-100 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 text-emerald-900 dark:text-emerald-200'
                              : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
                          }`,
                        },
                        el('span', {
                          className: 'font-semibold',
                          text: `${asrt.passed ? '✓' : '✕'} ${asrt.label}`,
                        }),
                        asrt.expected || asrt.actual
                          ? el('span', {
                              dir: 'ltr',
                              className: 'font-mono-num text-[10px] opacity-85',
                              text: `${asrt.actual || ''} (expected: ${asrt.expected || ''})`,
                            })
                          : null
                      )
                    )
                  )
                : null
            )
          )
        )
  );

  // ==================== 6. RECENT ISOLATED TEST DEPOSITS ====================
  const testDepositsCard = el(
    'div',
    { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 shadow-sm space-y-3' },
    el('h2', {
      className: 'text-sm font-bold text-slate-900 dark:text-white',
      text: isAr
        ? `4. سجل إيداعات الاختبار المعزولة (${recentTestDeposits.length})`
        : `4. Isolated Test Deposit Records (${recentTestDeposits.length})`,
    }),
    recentTestDeposits.length === 0
      ? el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400 py-4 text-center',
          text: isAr ? 'لا توجد سجلات اختبار حالياً.' : 'No isolated test deposits stored.',
        })
      : el(
          'div',
          { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
          ...recentTestDeposits.map((d) =>
            el(
              'div',
              { className: 'py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs' },
              el(
                'div',
                { className: 'space-y-0.5' },
                el(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2' },
                  el('span', {
                    className: 'rounded-md px-2 py-0.5 text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700',
                    text: 'TEST',
                  }),
                  el('span', { className: 'font-bold text-slate-900 dark:text-white', text: `@${d.username} · ${d.payment_method}` }),
                  el('span', { dir: 'ltr', className: 'font-mono-num text-[11px] text-slate-500 dark:text-slate-400', text: d.reference_code })
                ),
                el('p', {
                  className: 'text-[11px] text-slate-500 dark:text-slate-400',
                  text: `${d.note || ''} · ${d.created_at}`,
                })
              ),
              el(
                'div',
                { className: 'text-end font-mono-num' },
                el('p', {
                  className: 'font-bold text-emerald-600 dark:text-emerald-400',
                  text: `+${formatUsd4(d.amount_usd)}`,
                }),
                Number(d.fee_amount_usd || 0) > 0
                  ? el('p', {
                      className: 'text-[10px] text-amber-700 dark:text-amber-300',
                      text: `${isAr ? 'عمولة' : 'Fee'} -${formatUsd4(d.fee_amount_usd)} (${Number(d.fee_percent || 0)}%)`,
                    })
                  : null
              )
            )
          )
        )
  );

  // ==================== 0. LIVE SAM API WALLET TEST CARD ====================
  const selectedSamMethod = uiDraft.samMethodKey.startsWith('method:')
    ? methods.find((m) => Number(m.id) === Number(uiDraft.samMethodKey.slice(7)))
    : null;

  const samMethodSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        uiDraft.samMethodKey = e.target.value;
        if (uiDraft.samMethodKey.startsWith('method:')) {
          const pickedM = methods.find((m) => Number(m.id) === Number(uiDraft.samMethodKey.slice(7)));
          if (pickedM) {
            uiDraft.samWalletId = String(pickedM.sam_wallet_id || '');
            uiDraft.samProvider = String(pickedM.sam_provider || '').toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
            uiDraft.samCurrencyCode = String(pickedM.currency_code || (uiDraft.samProvider === 'syriatel' ? 'SYP' : 'USD')).toUpperCase();
          }
        } else if (uiDraft.samMethodKey === 'preset:shamcash') {
          uiDraft.samProvider = 'shamcash';
          uiDraft.samCurrencyCode = 'USD';
        } else {
          uiDraft.samProvider = 'syriatel';
          uiDraft.samCurrencyCode = 'SYP';
        }
        setState({});
      },
    },
    ...renderMethodOptions()
  );
  samMethodSelect.value = uiDraft.samMethodKey;

  const samTokenInput = el('input', {
    type: uiDraft.samShowToken ? 'text' : 'password',
    dir: 'ltr',
    autocomplete: 'off',
    value: uiDraft.samApiToken,
    placeholder: selectedSamMethod?.has_sam_token
      ? isAr
        ? 'تم حفظ توكن للوسيلة — اتركه فارغاً لاستخدامه أو أدخل توكن آخر'
        : 'Token saved on method — leave blank or paste override'
      : isAr
        ? 'أدخل Sam API Token (مثل sam_live_...)'
        : 'Enter Sam API Token (e.g. sam_live_...)',
    className:
      'flex-1 min-w-0 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      uiDraft.samApiToken = e.target.value;
    },
  });

  const samWalletsSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        const pickedId = e.target.value;
        if (!pickedId) return;
        uiDraft.samWalletId = pickedId;
        const pickedW = (uiDraft.samWallets || []).find((w) => String(w.identifier || w.id) === String(pickedId));
        if (pickedW) {
          const prov = String(pickedW.provider || '').toLowerCase();
          uiDraft.samProvider = prov.includes('syriatel') ? 'syriatel' : 'shamcash';
          if (pickedW.currency) uiDraft.samCurrencyCode = String(pickedW.currency).toUpperCase();
        }
        setState({});
      },
    },
    el('option', {
      value: '',
      text:
        uiDraft.samWallets.length > 0
          ? isAr
            ? '-- اختر محفظة من القائمة --'
            : '-- Choose a fetched wallet --'
          : isAr
            ? 'اضغط «جلب المحافظ» لعرض محافظ Sam API'
            : 'Click "Fetch Wallets" to load wallets',
    }),
    ...uiDraft.samWallets.map((w) => {
      const val = String(w.identifier || w.id || '');
      const provText = w.providerDisplayName || w.provider || '';
      const balText =
        w.balance !== undefined && w.balance !== null ? ` · ${w.balance} ${w.currency || ''}`.trim() : '';
      return el('option', {
        value: val,
        text: `${provText ? `${provText} — ` : ''}${w.label || val} (${val})${balText}`,
      });
    })
  );
  if (uiDraft.samWalletId && uiDraft.samWallets.some((w) => String(w.identifier || w.id) === String(uiDraft.samWalletId))) {
    samWalletsSelect.value = uiDraft.samWalletId;
  }

  const samWalletIdInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: uiDraft.samWalletId,
    placeholder: uiDraft.samProvider === 'syriatel' ? '09XXXXXXXX' : 'sham_wallet_address',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      uiDraft.samWalletId = e.target.value;
    },
  });

  const samProviderSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        uiDraft.samProvider = e.target.value === 'shamcash' ? 'shamcash' : 'syriatel';
        if (!uiDraft.samCurrencyCode) {
          uiDraft.samCurrencyCode = uiDraft.samProvider === 'syriatel' ? 'SYP' : 'USD';
        }
      },
    },
    el('option', { value: 'syriatel', text: isAr ? 'سيرياتيل كاش (Syriatel Cash)' : 'Syriatel Cash' }),
    el('option', { value: 'shamcash', text: isAr ? 'شام كاش (ShamCash)' : 'ShamCash' })
  );
  samProviderSelect.value = uiDraft.samProvider === 'shamcash' ? 'shamcash' : 'syriatel';

  const samCurrencyInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: uiDraft.samCurrencyCode,
    placeholder: 'SYP / USD',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white uppercase',
    onInput: (e) => {
      uiDraft.samCurrencyCode = e.target.value.toUpperCase();
    },
  });

  const samProbeRefInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: uiDraft.samProbeRef,
    placeholder: isAr ? 'رقم حوالة للتحقق (اختياري)' : 'Transaction Ref probe (optional)',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      uiDraft.samProbeRef = e.target.value;
    },
  });

  const samProbeAmountInput = el('input', {
    type: 'number',
    step: 'any',
    dir: 'ltr',
    value: uiDraft.samProbeAmount,
    placeholder: isAr ? 'المبلغ المتوقع (اختياري)' : 'Expected amount (optional)',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      uiDraft.samProbeAmount = e.target.value;
    },
  });

  const renderSamLiveReportCard = (samRes) => {
    if (!samRes) return null;
    const balOk = Boolean(samRes.balance_check?.ok);
    const txOk = Boolean(samRes.transactions_check?.ok);
    const balances = Array.isArray(samRes.balances) ? samRes.balances : [];
    const txs = Array.isArray(samRes.transactions) ? samRes.transactions : [];
    const diagErr = samRes.diagnostic_error || samRes.balance_check?.error || samRes.transactions_check?.error || null;
    const probe = samRes.verification_probe;

    return el(
      'div',
      {
        className: `rounded-2xl border p-4 space-y-3 ${
          samRes.ok
            ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20'
            : 'border-rose-200 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/20'
        }`,
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          el('span', {
            className: `px-2.5 py-0.5 rounded-lg text-[11px] font-extrabold ${
              samRes.ok ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
            }`,
            text: samRes.ok
              ? isAr
                ? 'تم الاتصال بـ Sam API بنجاح ✓'
                : 'Sam API Connected ✓'
              : isAr
                ? 'تنبيه / فشل اختبار Sam API ✕'
                : 'Sam API Check Alert ✕',
          }),
          el('span', {
            dir: 'ltr',
            className: 'font-mono-num text-xs font-bold text-slate-800 dark:text-slate-100',
            text: `${samRes.provider || ''} · ${samRes.identifier || '—'}`,
          })
        ),
        samRes.endpoints?.balance
          ? el('span', {
              dir: 'ltr',
              className: 'font-mono-num text-[10px] text-slate-500 dark:text-slate-400',
              text: samRes.endpoints.balance,
            })
          : null
      ),

      diagErr
        ? el(
            'div',
            { className: 'rounded-xl border border-rose-200 dark:border-rose-800 bg-white dark:bg-[#0B0F17] p-3 space-y-1 text-xs' },
            el('p', {
              className: 'font-bold text-rose-700 dark:text-rose-300',
              text: `${diagErr.status || ''} ${diagErr.code || ''}: ${diagErr.message || samRes.error || ''}`,
            }),
            diagErr.upstream_message
              ? el('p', { dir: 'ltr', className: 'font-mono-num text-[11px] text-rose-600 dark:text-rose-400', text: `Provider: ${diagErr.upstream_message}` })
              : null
          )
        : null,

      balOk
        ? el(
            'div',
            { className: 'space-y-1.5' },
            el('p', { className: 'text-[11px] font-bold text-slate-700 dark:text-slate-200', text: isAr ? 'أرصدة المحفظة الحقيقية:' : 'Live Wallet Balances:' }),
            el(
              'div',
              { className: 'flex flex-wrap gap-2' },
              ...(balances.length > 0
                ? balances
                : [{ amount: samRes.balance ?? 0, currency: samRes.currency || uiDraft.samCurrencyCode }]
              ).map((b) =>
                el('span', {
                  dir: 'ltr',
                  className:
                    'rounded-lg border border-sky-200 dark:border-sky-800 bg-white dark:bg-[#0B0F17] px-2.5 py-1 font-mono-num text-xs font-extrabold text-[#0284C7] dark:text-[#38BDF8]',
                  text: `${b.amount ?? 0} ${b.currency || ''}${b.label ? ` (${b.label})` : ''}`.trim(),
                })
              )
            )
          )
        : null,

      txOk
        ? el(
            'div',
            { className: 'space-y-1.5' },
            el('p', {
              className: 'text-[11px] font-bold text-slate-700 dark:text-slate-200',
              text: isAr ? `آخر الحوالات الواردة من Sam API (${txs.length}):` : `Recent Sam API Incoming Transfers (${txs.length}):`,
            }),
            txs.length > 0
              ? el(
                  'div',
                  { className: 'overflow-x-auto rounded-xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17]' },
                  el(
                    'table',
                    { className: 'w-full text-[11px] text-start' },
                    el(
                      'thead',
                      { className: 'bg-sky-50/80 dark:bg-[#111827] text-slate-600 dark:text-slate-300' },
                      el(
                        'tr',
                        {},
                        el('th', { className: 'px-2.5 py-1.5 font-semibold', text: isAr ? 'رقم العملية' : 'Tx ID' }),
                        el('th', { className: 'px-2.5 py-1.5 font-semibold', text: isAr ? 'المبلغ' : 'Amount' }),
                        el('th', { className: 'px-2.5 py-1.5 font-semibold', text: isAr ? 'المرسل' : 'Counterparty' }),
                        el('th', { className: 'px-2.5 py-1.5 font-semibold', text: isAr ? 'التاريخ' : 'Date' })
                      )
                    ),
                    el(
                      'tbody',
                      { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
                      ...txs.map((tx) =>
                        el(
                          'tr',
                          {},
                          el('td', { dir: 'ltr', className: 'px-2.5 py-1.5 font-mono-num font-bold text-slate-900 dark:text-white', text: tx.id || '—' }),
                          el('td', { dir: 'ltr', className: 'px-2.5 py-1.5 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `${tx.amount ?? 0} ${tx.currency || ''}`.trim() }),
                          el('td', { className: 'px-2.5 py-1.5 text-slate-600 dark:text-slate-300', text: tx.counterparty || '—' }),
                          el('td', { dir: 'ltr', className: 'px-2.5 py-1.5 font-mono-num text-slate-500 dark:text-slate-400', text: tx.occurredAt || '—' })
                        )
                      )
                    )
                  )
                )
              : el('p', {
                  className: 'text-[11px] text-slate-500 dark:text-slate-400',
                  text: isAr ? 'اتصال الحوالات الواردة سليم — لا توجد حوالات واردة مسجلة حالياً.' : 'Incoming feed OK — 0 recent transfers.',
                })
          )
        : null,

      probe && probe.tested
        ? el(
            'div',
            {
              className: `rounded-xl border p-3 text-xs space-y-1 ${
                probe.matched
                  ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                  : 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
              }`,
            },
            el('p', {
              className: 'font-bold',
              text: `${probe.matched ? '✓' : '⚠'} ${probe.reasonCode}: ${probe.reasonText}`,
            }),
            probe.commissionPreview
              ? el('p', {
                  className: 'font-mono-num text-[11px]',
                  text: `Gross: ${probe.commissionPreview.grossAmountUsd} · Fee: ${probe.commissionPreview.feeAmountUsd} · Net: ${probe.commissionPreview.netAmountUsd}`,
                })
              : null
          )
        : null
    );
  };

  const liveSamCard = el(
    'div',
    { className: 'rounded-2xl border-2 border-sky-200 dark:border-sky-800/70 bg-white dark:bg-[#111827] p-5 shadow-sm space-y-4' },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3 border-b border-sky-100 dark:border-slate-800 pb-3' },
      el(
        'div',
        { className: 'space-y-0.5' },
        el('h2', {
          className: 'text-sm font-extrabold text-slate-900 dark:text-white',
          text: isAr
            ? 'اختبار الإيداع التلقائي المباشر عبر مزود Sam API (بالتوكن والمحفظة المختارة)'
            : 'Live Sam API Auto-Deposit Test (Using Admin Token & Selected Wallet)',
        }),
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400',
          text: isAr
            ? 'يتصل فعلياً بمزود Sam API باستخدام التوكن والمحفظة المختارة (مثل سيريتل كاش أو شام كاش) لفحص الرصيد والحوالات الواردة ومطابقة المرجع.'
            : 'Directly connects to Sam API using your API token and chosen wallet to inspect live balances, incoming transfers, and reference verification.',
        })
      ),
      selectedSamMethod?.has_sam_token
        ? el('span', {
            className:
              'rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300',
            text: isAr ? 'التوكن محفوظ في الوسيلة ✓' : 'Method Token Saved ✓',
          })
        : null
    ),

    el(
      'div',
      { className: 'grid grid-cols-1 md:grid-cols-2 gap-3' },
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'الوسيلة المرتبطة (أو قالب افتراضي)' : 'Deposit Method / Preset' }),
        samMethodSelect
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'توكن Sam API (API Token)' : 'Sam API Token' }),
        el(
          'div',
          { className: 'flex items-center gap-1.5' },
          samTokenInput,
          el('button', {
            type: 'button',
            className:
              'px-2.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 cursor-pointer whitespace-nowrap',
            text: uiDraft.samShowToken ? (isAr ? 'إخفاء' : 'Hide') : (isAr ? 'إظهار' : 'Show'),
            onClick: () => {
              uiDraft.samShowToken = !uiDraft.samShowToken;
              setState({});
            },
          }),
          el('button', {
            type: 'button',
            disabled: uiDraft.fetchingSamWallets,
            className:
              'px-3 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-bold cursor-pointer whitespace-nowrap disabled:opacity-60 transition-colors',
            text: uiDraft.fetchingSamWallets ? (isAr ? 'جلب...' : 'Fetching...') : (isAr ? 'جلب المحافظ' : 'Fetch Wallets'),
            onClick: async () => {
              uiDraft.fetchingSamWallets = true;
              setState({});
              try {
                const methodParams = parseMethodSelection(uiDraft.samMethodKey);
                const res = await apiFetch('/api/admin/deposit-methods/sam-wallets', {
                  method: 'POST',
                  body: {
                    sam_api_token: samTokenInput.value.trim(),
                    method_id: methodParams.method_id || 0,
                  },
                });
                uiDraft.samWallets = Array.isArray(res?.wallets) ? res.wallets : [];
                if (uiDraft.samWallets.length > 0 && !uiDraft.samWalletId.trim()) {
                  const first = uiDraft.samWallets[0];
                  uiDraft.samWalletId = String(first.identifier || first.id || '');
                  uiDraft.samProvider = String(first.provider || '').toLowerCase().includes('syriatel') ? 'syriatel' : 'shamcash';
                  if (first.currency) uiDraft.samCurrencyCode = String(first.currency).toUpperCase();
                }
                showToast(
                  uiDraft.samWallets.length > 0
                    ? isAr
                      ? `تم جلب ${uiDraft.samWallets.length} محفظة من Sam API`
                      : `Loaded ${uiDraft.samWallets.length} wallets`
                    : isAr
                      ? 'لم يتم العثور على محافظ في هذا الحساب'
                      : 'No wallets returned',
                  uiDraft.samWallets.length > 0 ? 'success' : 'error'
                );
              } catch (err) {
                showToast(err.message, 'error');
              } finally {
                uiDraft.fetchingSamWallets = false;
                setState({});
              }
            },
          })
        )
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'اختيار المحفظة من Sam API' : 'Select Sam Wallet' }),
        samWalletsSelect
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-3 gap-2' },
        el(
          'div',
          { className: 'space-y-1 sm:col-span-1' },
          el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'المزوّد' : 'Provider' }),
          samProviderSelect
        ),
        el(
          'div',
          { className: 'space-y-1 sm:col-span-1' },
          el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'معرّف المحفظة' : 'Wallet ID' }),
          samWalletIdInput
        ),
        el(
          'div',
          { className: 'space-y-1 sm:col-span-1' },
          el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'العملة' : 'Currency' }),
          samCurrencyInput
        )
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'رقم حوالة لفحص المطابقة (اختياري)' : 'Reference Probe (Optional)' }),
        samProbeRefInput
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300', text: isAr ? 'المبلغ المتوقع (اختياري)' : 'Expected Amount (Optional)' }),
        samProbeAmountInput
      )
    ),

    el(
      'div',
      { className: 'flex flex-wrap items-center gap-2' },
      el('button', {
        type: 'button',
        disabled: uiDraft.runningSamTest,
        className:
          'px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer whitespace-nowrap shadow-sm disabled:opacity-60 transition-opacity',
        text: uiDraft.runningSamTest
          ? isAr
            ? 'جاري فحص مزود Sam API...'
            : 'Testing Sam API Wallet...'
          : isAr
            ? 'تشغيل اختبار Sam API بالمحفظة المختارة'
            : 'Run Live Sam API Wallet Test',
        onClick: async () => {
          uiDraft.runningSamTest = true;
          setState({});
          try {
            const methodParams = parseMethodSelection(uiDraft.samMethodKey);
            const res = await apiFetch('/api/admin/auto-deposit-sandbox/sam-test', {
              method: 'POST',
              body: {
                ...methodParams,
                sam_api_token: samTokenInput.value.trim(),
                sam_wallet_id: samWalletIdInput.value.trim(),
                sam_provider: samProviderSelect.value,
                currency_code: samCurrencyInput.value.trim() || 'SYP',
                transactionRef: samProbeRefInput.value.trim() || undefined,
                amount: samProbeAmountInput.value.trim() || undefined,
              },
            });
            updateBundle({}, { samLiveReport: res });
            showToast(
              res?.ok
                ? isAr
                  ? `نجح الاتصال بمحفظة ${res.provider} (${res.identifier}) — الرصيد: ${res.balance ?? 0} ${res.currency || ''}`
                  : `Sam API OK (${res.provider} · ${res.balance ?? 0} ${res.currency || ''})`
                : res?.diagnostic_error?.message || res?.error || (isAr ? 'تنبيه من Sam API' : 'Sam API diagnostic alert'),
              res?.ok ? 'success' : 'error'
            );
          } catch (err) {
            const payload = err?.data || {
              ok: false,
              provider: samProviderSelect.value,
              identifier: samWalletIdInput.value.trim(),
              error: err.message,
              diagnostic_error: {
                status: err?.status || 400,
                code: err?.code || 'SAM_TEST_ERROR',
                message: err.message,
              },
            };
            updateBundle({}, { samLiveReport: payload });
            showToast(err.message, 'error');
          } finally {
            uiDraft.runningSamTest = false;
            setState({});
          }
        },
      })
    ),

    renderSamLiveReportCard(bundle.samLiveReport)
  );

  return el(
    'div',
    { className: 'space-y-5' },
    warningBanner,
    kpiSection,
    liveSamCard,
    suiteRunnerCard,
    customSimCard,
    reportCard,
    testDepositsCard
  );
}
