import { el, isSafeHref, isSafeImagePreviewUrl } from '../../dom.js';
import { compressImageToWebp } from '../../imageUtils.js';
import { svgIcon } from '../../icons.js';
import { apiFetch, loadAdminData, setState, showToast, state, uploadCompressedImageData } from '../../state.js';

const pmDraft = {
  editingId: null,
  imageUrl: '',
  pendingImage: null,
  addresses: [{ label: '', value: '' }],
  requiredFields: [],
  depositType: 'manual',
  currencyCode: 'USD',
  samWalletId: '',
  samProvider: '',
  samVerifyMode: 'both',
  samWallets: [],
};

function parseJsonArr(val) {
  if (Array.isArray(val)) return val;
  try {
    const parsed = JSON.parse(val || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isLikelyImageUrl(val) {
  const s = String(val || '').trim();
  if (!s || !isSafeHref(s, false)) return false;
  const lower = s.toLowerCase();
  return (
    lower.startsWith('/uploads/') ||
    lower.startsWith('/media/') ||
    /\.(webp|png|jpe?g|gif)(\?|$)/i.test(lower)
  );
}

export function renderPaymentMethodsTab() {
  const { lang, adminPaymentMethods, adminCurrencies, adminVipTiers } = state;
  const isAr = lang === 'ar';

  const editingMethod = pmDraft.editingId
    ? (adminPaymentMethods || []).find((m) => m.id === pmDraft.editingId)
    : null;

  const nameArInput = el('input', {
    type: 'text',
    value: editingMethod?.name_ar || '',
    placeholder: isAr ? 'اسم وسيلة الإيداع (مثال: شام كاش / USDT)' : 'Method Name',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });
  const nameEnInput = el('input', {
    type: 'text',
    value: editingMethod?.name_en || '',
    placeholder: isAr ? 'الاسم بالإنجليزية (اختياري)' : 'English Name (optional)',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });
  const minUsdInput = el('input', {
    type: 'number',
    step: 'any',
    min: '0.01',
    value: editingMethod?.min_amount_usd ?? 1,
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const maxUsdInput = el('input', {
    type: 'number',
    step: 'any',
    min: '0.1',
    value: editingMethod?.max_amount_usd ?? 50000,
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const sortOrderInput = el('input', {
    type: 'number',
    step: '1',
    value: editingMethod?.sort_order ?? 0,
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const descArInput = el('textarea', {
    rows: '2',
    value: editingMethod?.description_ar || '',
    placeholder: isAr ? 'تعليمات التحويل والإيداع للمستخدم (تظهر عند اختيار الوسيلة)...' : 'Transfer instructions (Arabic)',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });
  const descEnInput = el('textarea', {
    rows: '2',
    value: editingMethod?.description_en || '',
    placeholder: isAr ? 'التعليمات بالإنجليزية (اختياري)...' : 'Transfer instructions (English)',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });

  // Image URL + R2 Upload for Deposit Method Card
  const currentImgSrc = pmDraft.pendingImage?.previewUrl || pmDraft.imageUrl || '';
  const imageUrlInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: pmDraft.imageUrl || '',
    placeholder: 'https://... or /media/...',
    className:
      'flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    onInput: (e) => {
      pmDraft.imageUrl = e.target.value.trim();
    },
  });
  const pmImgStatus = el('span', { className: 'text-[11px] text-slate-500 dark:text-slate-400' });
  const pmImgPreview = el('img', {
    src: isSafeImagePreviewUrl(currentImgSrc) ? currentImgSrc : '',
    alt: 'Method icon',
    className: `${isSafeImagePreviewUrl(currentImgSrc) ? '' : 'hidden '}w-14 h-14 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0`,
  });
  const pmImgFileInput = el('input', {
    type: 'file',
    accept: 'image/*',
    className: 'hidden',
    onChange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageToWebp(file, { mode: 'card' });
        if (pmDraft.pendingImage?.previewUrl) URL.revokeObjectURL(pmDraft.pendingImage.previewUrl);
        pmDraft.pendingImage = compressed;
        if (isSafeImagePreviewUrl(compressed.previewUrl)) {
          pmImgPreview.src = compressed.previewUrl;
          pmImgPreview.classList.remove('hidden');
        }
        pmImgStatus.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        pmImgFileInput.value = '';
      }
    },
  });

  const groupAddressesCb = el('input', {
    type: 'checkbox',
    checked: Boolean(editingMethod?.group_addresses),
  });
  const groupTitleInput = el('input', {
    type: 'text',
    value: editingMethod?.group_title || '',
    placeholder: isAr ? 'عنوان المجموعة الموحد (اختياري)' : 'Unified group title',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });
  const discountPctInput = el('input', {
    type: 'number',
    step: '0.1',
    min: '0',
    max: '50',
    value: editingMethod?.discount_percent ?? 0,
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const discountEnabledCb = el('input', {
    type: 'checkbox',
    checked: Boolean(editingMethod?.discount_enabled),
  });
  const requiresProofCb = el('input', {
    type: 'checkbox',
    checked: Boolean(editingMethod?.requires_proof),
  });
  const isActiveCb = el('input', {
    type: 'checkbox',
    checked: editingMethod ? Boolean(editingMethod.is_active) : true,
  });

  const existingAllowedCur = editingMethod ? parseJsonArr(editingMethod.allowed_currencies_json) : [];
  const existingAllowedVip = editingMethod ? parseJsonArr(editingMethod.allowed_vip_ids_json).map(Number) : [];

  const curCheckboxes = (adminCurrencies || []).map((c) => {
    const cb = el('input', {
      type: 'checkbox',
      value: c.code,
      checked: existingAllowedCur.includes(c.code),
    });
    return { code: c.code, cb };
  });

  const vipCheckboxes = (adminVipTiers || []).map((v) => {
    const cb = el('input', {
      type: 'checkbox',
      value: String(v.id),
      checked: existingAllowedVip.includes(Number(v.id)),
    });
    return { id: Number(v.id), name: isAr ? v.name_ar : v.name_en, cb };
  });

  const resetPmDraft = () => {
    if (pmDraft.pendingImage?.previewUrl) URL.revokeObjectURL(pmDraft.pendingImage.previewUrl);
    pmDraft.editingId = null;
    pmDraft.imageUrl = '';
    pmDraft.pendingImage = null;
    pmDraft.addresses = [{ label: '', value: '' }];
    pmDraft.requiredFields = [];
    pmDraft.depositType = 'manual';
    pmDraft.currencyCode = 'USD';
    pmDraft.samWalletId = '';
    pmDraft.samProvider = '';
    pmDraft.samVerifyMode = 'both';
    pmDraft.samWallets = [];
  };

  const availableCurrencyList = [
    { code: 'USD', name_ar: 'دولار أمريكي', name_en: 'US Dollar' },
    ...(adminCurrencies || []).filter((c) => String(c.code || '').toUpperCase() !== 'USD'),
  ];

  const samSectionEl = el('div', {
    className: `${
      pmDraft.depositType === 'automatic' ? '' : 'hidden '
    }rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/50 dark:bg-rose-950/20 p-4 space-y-3`,
  });

  const depositTypeSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white',
      onChange: (e) => {
        pmDraft.depositType = e.target.value;
        samSectionEl.classList.toggle('hidden', pmDraft.depositType !== 'automatic');
      },
    },
    el('option', {
      value: 'manual',
      text: isAr ? 'تحويل يدوي (Manual)' : 'Manual Deposit',
      selected: pmDraft.depositType !== 'automatic',
    }),
    el('option', {
      value: 'automatic',
      text: isAr ? 'دفع تلقائي عبر Sam API (Automatic)' : 'Automatic via Sam API',
      selected: pmDraft.depositType === 'automatic',
    })
  );

  const getCurrencyRateInfo = (code) => {
    const upper = String(code || 'USD').toUpperCase();
    if (upper === 'USD') {
      return { code: 'USD', rate: 1, decimals: 2, label: isAr ? 'دولار أمريكي' : 'US Dollar' };
    }
    const found = (adminCurrencies || []).find((c) => String(c.code || '').toUpperCase() === upper);
    const rate = Number(found?.rate_per_usd || state.settings?.exchange_rates?.[upper] || 1) || 1;
    const decimals = Number.isFinite(Number(found?.decimals)) ? Math.max(0, Math.min(4, Number(found.decimals))) : 2;
    const sym = String(found?.symbol || '').trim();
    const label = sym || (isAr ? found?.name_ar : found?.name_en) || upper;
    return { code: upper, rate, decimals, label };
  };

  const localLimitsBox = el('div', {
    className:
      'hidden rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/25 p-3.5 space-y-2.5',
  });
  const localLimitsRateLabel = el('span', {
    className: 'text-[11px] font-mono-num font-bold text-rose-700 dark:text-rose-300',
  });
  const minLocalLabel = el('label', {
    className: 'block text-[11px] font-semibold mb-1 text-slate-600 dark:text-slate-300',
  });
  const maxLocalLabel = el('label', {
    className: 'block text-[11px] font-semibold mb-1 text-slate-600 dark:text-slate-300',
  });
  const minLocalInput = el('input', {
    type: 'number',
    step: 'any',
    min: '0',
    className:
      'w-full rounded-xl border border-rose-200 dark:border-rose-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const maxLocalInput = el('input', {
    type: 'number',
    step: 'any',
    min: '0',
    className:
      'w-full rounded-xl border border-rose-200 dark:border-rose-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const syncLocalFromUsd = () => {
    const info = getCurrencyRateInfo(pmDraft.currencyCode);
    if (info.code === 'USD') {
      localLimitsBox.classList.add('hidden');
      return;
    }
    localLimitsBox.classList.remove('hidden');
    localLimitsRateLabel.textContent = `1 USD = ${info.rate.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${info.label}`;
    minLocalLabel.textContent = isAr
      ? `الحد الأدنى بعملة الإيداع (${info.label})`
      : `Min Limit (${info.label})`;
    maxLocalLabel.textContent = isAr
      ? `الحد الأقصى بعملة الإيداع (${info.label})`
      : `Max Limit (${info.label})`;
    const minUsd = Number(minUsdInput.value || 0);
    const maxUsd = Number(maxUsdInput.value || 0);
    minLocalInput.value = Number.isFinite(minUsd) && minUsd > 0 ? String(Number((minUsd * info.rate).toFixed(info.decimals))) : '';
    maxLocalInput.value = Number.isFinite(maxUsd) && maxUsd > 0 ? String(Number((maxUsd * info.rate).toFixed(info.decimals))) : '';
  };

  minLocalInput.addEventListener('input', () => {
    const info = getCurrencyRateInfo(pmDraft.currencyCode);
    const localVal = Number(minLocalInput.value || 0);
    if (info.rate > 0 && Number.isFinite(localVal) && localVal > 0) {
      minUsdInput.value = String(Number((localVal / info.rate).toFixed(4)));
    }
  });
  maxLocalInput.addEventListener('input', () => {
    const info = getCurrencyRateInfo(pmDraft.currencyCode);
    const localVal = Number(maxLocalInput.value || 0);
    if (info.rate > 0 && Number.isFinite(localVal) && localVal > 0) {
      maxUsdInput.value = String(Number((localVal / info.rate).toFixed(4)));
    }
  });
  minUsdInput.addEventListener('input', () => syncLocalFromUsd());
  maxUsdInput.addEventListener('input', () => syncLocalFromUsd());

  localLimitsBox.append(
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-2' },
      el('p', {
        className: 'text-xs font-bold text-rose-900 dark:text-rose-200',
        text: isAr
          ? 'حاسبة الحدود التلقائية بعملة الإيداع المختارة'
          : 'Auto Deposit Currency Limit Converter',
      }),
      localLimitsRateLabel
    ),
    el(
      'div',
      { className: 'grid grid-cols-1 sm:grid-cols-2 gap-3' },
      el('div', {}, minLocalLabel, minLocalInput),
      el('div', {}, maxLocalLabel, maxLocalInput)
    ),
    el('p', {
      className: 'text-[10px] text-slate-600 dark:text-slate-300',
      text: isAr
        ? 'يمكنك كتابة الحد بالعملة المحلية وسيُحسب معادله بالدولار تلقائياً والعكس صحيح.'
        : 'Type limits in local currency to auto-calculate USD equivalents or vice versa.',
    })
  );

  const currencySelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num font-semibold text-slate-900 dark:text-white',
      onChange: (e) => {
        pmDraft.currencyCode = e.target.value;
        syncLocalFromUsd();
      },
    },
    ...availableCurrencyList.map((c) =>
      el('option', {
        value: c.code,
        text: `${c.code} — ${isAr ? c.name_ar : c.name_en || c.name_ar}`,
        selected: String(pmDraft.currencyCode || 'USD').toUpperCase() === String(c.code).toUpperCase(),
      })
    )
  );
  syncLocalFromUsd();

  const samTokenInput = el('input', {
    type: 'password',
    dir: 'ltr',
    autocomplete: 'off',
    placeholder: editingMethod?.has_sam_token
      ? isAr
        ? '•••••• (محفوظ — اتركه فارغاً للإبقاء عليه)'
        : '•••••• (Saved — leave blank to keep)'
      : 'Sam API Token (Bearer...)',
    className:
      'flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const samWalletIdInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: pmDraft.samWalletId || '',
    placeholder: isAr ? 'معرف المحفظة / الهاتف / الكود في Sam API' : 'Sam Wallet Identifier / Phone / Address',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    onInput: (e) => {
      pmDraft.samWalletId = e.target.value;
    },
  });

  const samProviderSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        pmDraft.samProvider = e.target.value;
      },
    },
    el('option', { value: '', text: isAr ? 'تحديد تلقائي / شام كاش' : 'Auto / ShamCash', selected: !pmDraft.samProvider }),
    el('option', { value: 'shamcash', text: 'شام كاش (ShamCash)', selected: pmDraft.samProvider === 'shamcash' }),
    el('option', { value: 'syriatel', text: 'سيرياتيل كاش (Syriatel Cash)', selected: pmDraft.samProvider === 'syriatel' })
  );

  const samVerifyModeSelect = el(
    'select',
    {
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        pmDraft.samVerifyMode = e.target.value;
      },
    },
    el('option', { value: 'both', text: isAr ? 'رابط دفع + رقم العملية (كلاهما)' : 'Both (Invoice Link + Tx Ref)', selected: (pmDraft.samVerifyMode || 'both') === 'both' }),
    el('option', { value: 'invoice', text: isAr ? 'رابط الدفع فقط (Invoice Link)' : 'Invoice Link Only', selected: pmDraft.samVerifyMode === 'invoice' }),
    el('option', { value: 'transaction', text: isAr ? 'التحقق برقم العملية فقط (Transaction Ref)' : 'Transaction Ref Only', selected: pmDraft.samVerifyMode === 'transaction' })
  );

  const samWalletsSelect = el('select', {
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });

  const rebuildSamWalletOptions = () => {
    samWalletsSelect.replaceChildren(
      el('option', {
        value: '',
        text:
          pmDraft.samWallets.length > 0
            ? isAr
              ? `-- اختر محفظة (${pmDraft.samWallets.length}) --`
              : `-- Select Wallet (${pmDraft.samWallets.length}) --`
            : isAr
              ? '-- اضغط "جلب المحافظ" أولاً --'
              : '-- Click "Fetch Wallets" first --',
      }),
      ...pmDraft.samWallets.map((w) => {
        const wIdent = w.identifier || w.id;
        return el('option', {
          value: wIdent,
          text: `${w.providerDisplayName || w.label} — ${wIdent} (${w.currency || 'USD'})`,
          selected: String(pmDraft.samWalletId || '') === String(wIdent),
        });
      })
    );
  };
  rebuildSamWalletOptions();

  samWalletsSelect.addEventListener('change', (e) => {
    const pickedVal = e.target.value;
    const picked = pmDraft.samWallets.find((w) => (w.identifier || w.id) === pickedVal);
    if (!picked) return;
    pmDraft.samWalletId = picked.identifier || picked.id;
    samWalletIdInput.value = pmDraft.samWalletId;
    if (picked.provider === 'shamcash' || picked.provider === 'syriatel') {
      pmDraft.samProvider = picked.provider;
      samProviderSelect.value = picked.provider;
    }
    if (picked.currency && availableCurrencyList.some((c) => c.code === picked.currency)) {
      pmDraft.currencyCode = picked.currency;
      currencySelect.value = picked.currency;
      syncLocalFromUsd();
    }
    if (
      pmDraft.addresses.length === 1 &&
      !String(pmDraft.addresses[0]?.label || '').trim() &&
      !String(pmDraft.addresses[0]?.value || '').trim()
    ) {
      pmDraft.addresses[0] = {
        label: picked.providerDisplayName || picked.label || 'Wallet',
        value: pmDraft.samWalletId,
      };
    }
  });

  const fetchSamWalletsBtn = el('button', {
    type: 'button',
    className:
      'px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60',
    text: isAr ? 'جلب المحافظ' : 'Fetch Wallets',
    onClick: async () => {
      fetchSamWalletsBtn.disabled = true;
      fetchSamWalletsBtn.textContent = isAr ? 'جاري الجلب...' : 'Fetching...';
      try {
        const res = await apiFetch('/api/admin/deposit-methods/sam-wallets', {
          method: 'POST',
          body: {
            sam_api_token: samTokenInput.value.trim(),
            method_id: pmDraft.editingId || 0,
          },
        });
        pmDraft.samWallets = Array.isArray(res?.wallets) ? res.wallets : [];
        rebuildSamWalletOptions();
        if (pmDraft.samWallets.length === 0) {
          showToast(isAr ? 'لم يتم العثور على محافظ في هذا الحساب' : 'No wallets returned from Sam API', 'info');
        } else {
          showToast(
            isAr ? `تم جلب ${pmDraft.samWallets.length} محفظة بنجاح` : `Fetched ${pmDraft.samWallets.length} wallets`,
            'success'
          );
          if (!samWalletIdInput.value.trim() && pmDraft.samWallets[0]) {
            const firstW = pmDraft.samWallets[0];
            samWalletsSelect.value = firstW.identifier || firstW.id;
            samWalletsSelect.dispatchEvent(new Event('change'));
          }
        }
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        fetchSamWalletsBtn.disabled = false;
        fetchSamWalletsBtn.textContent = isAr ? 'جلب المحافظ' : 'Fetch Wallets';
      }
    },
  });

  samSectionEl.append(
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-2' },
      el('p', {
        className: 'text-xs font-bold text-rose-900 dark:text-rose-200',
        text: isAr ? 'إعدادات الربط التلقائي عبر Sam API (sam-api.pro)' : 'Sam API Automatic Deposit Configuration',
      }),
      editingMethod?.has_sam_token
        ? el('span', {
            className: 'rounded-lg bg-emerald-100 dark:bg-emerald-950/60 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300',
            text: isAr ? 'التوكن محفوظ ✓' : 'Token Saved ✓',
          })
        : null
    ),
    el(
      'div',
      { className: 'space-y-1.5' },
      el('label', {
        className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300',
        text: isAr ? 'رمز Sam API Token' : 'Sam API Token',
      }),
      el('div', { className: 'flex items-center gap-2' }, samTokenInput, fetchSamWalletsBtn)
    ),
    el(
      'div',
      { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3' },
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'اختيار محفظة' : 'Select Wallet' }),
        samWalletsSelect
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'معرف المحفظة' : 'Wallet Identifier' }),
        samWalletIdInput
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'مزود Sam API' : 'Sam Provider' }),
        samProviderSelect
      ),
      el(
        'div',
        { className: 'space-y-1' },
        el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300', text: isAr ? 'وضع التحقق' : 'Verification Mode' }),
        samVerifyModeSelect
      )
    )
  );

  return el(
    'div',
    { className: 'space-y-6' },
    // Add / Edit Form
    el(
      'form',
      {
        className:
          'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4',
        onSubmit: async (e) => {
          e.preventDefault();
          if (!nameArInput.value.trim()) {
            showToast(isAr ? 'يرجى إدخال اسم وسيلة الإيداع' : 'Method name required', 'error');
            return;
          }
          const cleanedAddrs = pmDraft.addresses
            .filter((a) => String(a.label || '').trim() || String(a.value || '').trim())
            .map((a) => ({ label: String(a.label || '').trim(), value: String(a.value || '').trim() }));
          const cleanedReqFields = pmDraft.requiredFields
            .filter((f) => String(f.label || '').trim())
            .map((f, idx) => ({
              key: f.key || `field_${idx + 1}`,
              label: String(f.label || '').trim(),
              type: ['text', 'number', 'image', 'textarea'].includes(String(f.type || '').toLowerCase())
                ? String(f.type).toLowerCase()
                : 'text',
              placeholder: String(f.placeholder || '').trim(),
              required: Boolean(f.required !== false),
            }));

          try {
            let finalImgUrl = imageUrlInput.value.trim();
            if (pmDraft.pendingImage) {
              finalImgUrl = await uploadCompressedImageData(pmDraft.pendingImage, { silent: true });
            }

            const payload = {
              name_ar: nameArInput.value.trim(),
              name_en: nameEnInput.value.trim() || nameArInput.value.trim(),
              image_url: finalImgUrl,
              description_ar: descArInput.value.trim(),
              description_en: descEnInput.value.trim() || descArInput.value.trim(),
              min_amount_usd: Number(minUsdInput.value || 1),
              max_amount_usd: Number(maxUsdInput.value || 50000),
              sort_order: Number(sortOrderInput.value || 0),
              group_addresses: groupAddressesCb.checked,
              group_title: groupTitleInput.value.trim(),
              addresses: cleanedAddrs,
              discount_enabled: discountEnabledCb.checked,
              discount_percent: Number(discountPctInput.value || 0),
              required_fields: cleanedReqFields,
              allowed_currencies: curCheckboxes.filter((x) => x.cb.checked).map((x) => x.code),
              allowed_vip_ids: vipCheckboxes.filter((x) => x.cb.checked).map((x) => x.id),
              requires_proof: requiresProofCb.checked,
              is_active: isActiveCb.checked,
              deposit_type: depositTypeSelect.value,
              currency_code: currencySelect.value || 'USD',
              sam_wallet_id: samWalletIdInput.value.trim(),
              sam_provider: samProviderSelect.value,
              sam_verify_mode: samVerifyModeSelect.value,
            };
            const cleanSamToken = samTokenInput.value.trim();
            if (cleanSamToken) {
              payload.sam_api_token = cleanSamToken;
            }

            if (pmDraft.editingId) {
              await apiFetch(`/api/admin/deposit-methods/${pmDraft.editingId}`, {
                method: 'PATCH',
                body: payload,
              });
              showToast(isAr ? 'تم تعديل وسيلة الإيداع' : 'Deposit method updated', 'success');
            } else {
              await apiFetch('/api/admin/deposit-methods', {
                method: 'POST',
                body: payload,
              });
              showToast(isAr ? 'تمت إضافة وسيلة الإيداع' : 'Deposit method added', 'success');
            }
            resetPmDraft();
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-3' },
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: editingMethod
            ? isAr
              ? `تعديل وسيلة الإيداع: ${editingMethod.name_ar}`
              : `Edit: ${editingMethod.name_en}`
            : isAr
              ? 'إضافة وسيلة إيداع / دفع جديدة'
              : 'Add Deposit / Payment Method',
        }),
        el(
          'div',
          { className: 'flex items-center gap-2' },
          el(
            'button',
            {
              type: 'button',
              className:
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs font-bold hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors cursor-pointer whitespace-nowrap',
              onClick: () => setState({ modal: { type: 'admin-finance-guide' } }),
            },
            el('span', { text: '📖' }),
            el('span', {
              text: isAr ? 'دليل العملات وطرق الإيداع' : 'Currencies & Deposit Guide',
            })
          ),
          editingMethod
            ? el('button', {
                type: 'button',
                className: 'text-xs text-slate-500 hover:underline cursor-pointer',
                text: isAr ? 'إلغاء التعديل' : 'Cancel Edit',
                onClick: () => {
                  resetPmDraft();
                  setState({});
                },
              })
            : null
        )
      ),

      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3' },
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'اسم الوسيلة' : 'Method Name' }), nameArInput),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'الاسم بالإنجليزية' : 'English Name' }), nameEnInput),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'الحد الأدنى ($)' : 'Min USD ($)' }), minUsdInput),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'الحد الأقصى ($)' : 'Max USD ($)' }), maxUsdInput),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'الترتيب' : 'Sort Order' }), sortOrderInput)
      ),

      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-3' },
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'نوع الإيداع' : 'Deposit Type' }), depositTypeSelect),
        el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'عملة الإيداع المعتمدة' : 'Deposit Currency' }), currencySelect)
      ),

      localLimitsBox,

      samSectionEl,

      // Card Image Upload & Instructions
      el(
        'div',
        { className: 'grid grid-cols-1 lg:grid-cols-12 gap-4 items-start' },
        el(
          'div',
          { className: 'lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5 bg-slate-50/70 dark:bg-slate-800/40' },
          el('label', { className: 'block text-[11px] font-bold text-slate-700 dark:text-slate-300', text: isAr ? 'صورة / شعار وسيلة الإيداع (R2)' : 'Method Icon / Card Image (R2)' }),
          el(
            'div',
            { className: 'flex items-center gap-3' },
            pmImgPreview,
            el(
              'div',
              { className: 'flex-1 space-y-2 min-w-0' },
              imageUrlInput,
              el(
                'div',
                { className: 'flex flex-wrap items-center gap-2' },
                pmImgFileInput,
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#881337] text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap',
                    onClick: () => pmImgFileInput.click(),
                  },
                  svgIcon('upload', 'w-3.5 h-3.5'),
                  el('span', { text: isAr ? 'رفع صورة إلى R2' : 'Upload to R2' })
                ),
                el('button', {
                  type: 'button',
                  className: 'px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-[11px] font-semibold cursor-pointer whitespace-nowrap',
                  text: isAr ? 'حذف الصورة' : 'Remove',
                  onClick: () => {
                    if (pmDraft.pendingImage?.previewUrl) URL.revokeObjectURL(pmDraft.pendingImage.previewUrl);
                    pmDraft.pendingImage = null;
                    pmDraft.imageUrl = '';
                    imageUrlInput.value = '';
                    pmImgPreview.src = '';
                    pmImgPreview.classList.add('hidden');
                    pmImgStatus.textContent = '';
                  },
                })
              ),
              pmImgStatus
            )
          )
        ),
        el(
          'div',
          { className: 'lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3' },
          el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'تعليمات الإيداع (عربي)' : 'Instructions (Arabic)' }), descArInput),
          el('div', {}, el('label', { className: 'block text-[11px] font-semibold mb-1 text-slate-500', text: isAr ? 'تعليمات الإيداع (إنجليزي)' : 'Instructions (English)' }), descEnInput)
        )
      ),

      // Grouping & Addresses
      el(
        'div',
        { className: 'rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-4 space-y-3' },
        el(
          'div',
          { className: 'flex flex-wrap items-center justify-between gap-3' },
          el(
            'label',
            { className: 'inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer' },
            groupAddressesCb,
            el('span', { text: isAr ? 'تجميع العناوين تحت اسم واحد' : 'Group addresses under one title' })
          ),
          el('button', {
            type: 'button',
            className: 'px-3 py-1.5 rounded-lg bg-[#881337] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
            text: isAr ? '+ إضافة عنوان' : '+ Add Address',
            onClick: () => {
              pmDraft.addresses.push({ label: '', value: '' });
              setState({});
            },
          })
        ),
        groupTitleInput,
        el('p', {
          className: 'text-[11px] font-bold text-slate-600 dark:text-slate-300',
          text: isAr ? 'عناوين التحويل (اسم الحقل + القيمة):' : 'Transfer Addresses (Label + Value):',
        }),
        ...pmDraft.addresses.map((addr, idx) =>
          el(
            'div',
            { className: 'grid grid-cols-1 sm:grid-cols-12 gap-2 items-center' },
            el('input', {
              type: 'text',
              value: addr.label || '',
              placeholder: isAr ? 'اسم الحقل (مثال: رقم الحساب / المحفظة)' : 'Field label',
              className:
                'sm:col-span-5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white',
              onInput: (e) => {
                pmDraft.addresses[idx].label = e.target.value;
              },
            }),
            el('input', {
              type: 'text',
              value: addr.value || '',
              placeholder: isAr ? 'القيمة (مثال: 123456789)' : 'Value',
              className:
                'sm:col-span-6 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
              onInput: (e) => {
                pmDraft.addresses[idx].value = e.target.value;
              },
            }),
            el('button', {
              type: 'button',
              className: 'sm:col-span-1 text-xs text-rose-600 font-semibold cursor-pointer',
              text: '✕',
              onClick: () => {
                pmDraft.addresses.splice(idx, 1);
                setState({});
              },
            })
          )
        )
      ),

      // Discount & Dynamic Custom User Fields Builder (text | number | image | textarea)
      el(
        'div',
        { className: 'grid grid-cols-1 lg:grid-cols-12 gap-4' },
        el(
          'div',
          { className: 'lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2' },
          el(
            'label',
            { className: 'inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer' },
            discountEnabledCb,
            el('span', { text: isAr ? 'تفعيل الخصم / البونص (%)' : 'Enable Discount / Bonus (%)' })
          ),
          discountPctInput
        ),
        el(
          'div',
          { className: 'lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5' },
          el(
            'div',
            { className: 'flex items-center justify-between gap-2' },
            el('span', {
              className: 'text-xs font-semibold text-slate-800 dark:text-slate-100',
              text: isAr ? 'الحقول الإضافية المطلوبة من المستخدم (نص / رقم / صورة / ملاحظات)' : 'Dynamic Custom User Fields',
            }),
            el('button', {
              type: 'button',
              className: 'px-2.5 py-1 rounded-lg bg-slate-800 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap',
              text: isAr ? '+ إضافة حقل مخصص' : '+ Add Custom Field',
              onClick: () => {
                pmDraft.requiredFields.push({ label: '', type: 'text', placeholder: '', required: true });
                setState({});
              },
            })
          ),
          ...pmDraft.requiredFields.map((rf, idx) =>
            el(
              'div',
              { className: 'grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-slate-50/70 dark:bg-slate-800/50 rounded-lg p-2' },
              el('input', {
                type: 'text',
                value: rf.label || '',
                placeholder: isAr ? 'اسم الحقل (مثال: اسم المحول / صورة الإيصال)' : 'Field label',
                className:
                  'sm:col-span-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
                onInput: (e) => {
                  pmDraft.requiredFields[idx].label = e.target.value;
                },
              }),
              el(
                'select',
                {
                  className:
                    'sm:col-span-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-white',
                  onChange: (e) => {
                    pmDraft.requiredFields[idx].type = e.target.value;
                  },
                },
                ...[
                  { v: 'text', l: isAr ? 'نص (Text)' : 'Text' },
                  { v: 'number', l: isAr ? 'رقم (Number)' : 'Number' },
                  { v: 'image', l: isAr ? 'صورة (Image)' : 'Image' },
                  { v: 'textarea', l: isAr ? 'نص طويل (Textarea)' : 'Textarea' },
                ].map((opt) =>
                  el('option', {
                    value: opt.v,
                    selected: (rf.type || 'text') === opt.v,
                    text: opt.l,
                  })
                )
              ),
              el('input', {
                type: 'text',
                value: rf.placeholder || '',
                placeholder: isAr ? 'نص تلميحي (اختياري)' : 'Placeholder',
                className:
                  'sm:col-span-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
                onInput: (e) => {
                  pmDraft.requiredFields[idx].placeholder = e.target.value;
                },
              }),
              el(
                'div',
                { className: 'sm:col-span-2 flex items-center justify-between gap-2' },
                el(
                  'label',
                  { className: 'inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer' },
                  el('input', {
                    type: 'checkbox',
                    checked: Boolean(rf.required !== false),
                    onChange: (e) => {
                      pmDraft.requiredFields[idx].required = e.target.checked;
                    },
                  }),
                  el('span', { text: isAr ? 'إلزامي' : 'Req' })
                ),
                el('button', {
                  type: 'button',
                  className: 'text-xs text-rose-600 font-bold cursor-pointer px-1',
                  text: '✕',
                  onClick: () => {
                    pmDraft.requiredFields.splice(idx, 1);
                    setState({});
                  },
                })
              )
            )
          )
        )
      ),

      // Allowed Currencies & VIP Tiers
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-4' },
        el(
          'div',
          { className: 'space-y-1.5' },
          el('p', {
            className: 'text-xs font-semibold text-slate-700 dark:text-slate-300',
            text: isAr ? 'العملات المسموحة (اتركها فارغة للكل):' : 'Allowed Currencies (empty = all):',
          }),
          el(
            'div',
            { className: 'flex flex-wrap gap-2.5' },
            ...curCheckboxes.map((x) =>
              el(
                'label',
                { className: 'inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200 cursor-pointer' },
                x.cb,
                el('span', { className: 'font-mono-num', text: x.code })
              )
            )
          )
        ),
        el(
          'div',
          { className: 'space-y-1.5' },
          el('p', {
            className: 'text-xs font-semibold text-slate-700 dark:text-slate-300',
            text: isAr ? 'العضويات المسموحة (VIP) (اتركها فارغة للكل):' : 'Allowed VIP Tiers (empty = all):',
          }),
          el(
            'div',
            { className: 'flex flex-wrap gap-2.5' },
            ...vipCheckboxes.map((x) =>
              el(
                'label',
                { className: 'inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200 cursor-pointer' },
                x.cb,
                el('span', { text: x.name })
              )
            )
          )
        )
      ),

      // Checkboxes + Save
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800' },
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-4' },
          el(
            'label',
            { className: 'inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer' },
            requiresProofCb,
            el('span', { text: isAr ? 'يتطلب إثبات صورة' : 'Requires Proof Image' })
          ),
          el(
            'label',
            { className: 'inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer' },
            isActiveCb,
            el('span', { text: isAr ? 'تفعيل الوسيلة (متاح)' : 'Method Active (Available)' })
          )
        ),
        el('button', {
          type: 'submit',
          className:
            'px-6 py-2.5 rounded-xl bg-[#881337] hover:bg-[#9F1239] dark:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
          text: isAr ? 'حفظ وسيلة الإيداع' : 'Save Method',
        })
      )
    ),

    // Table: قائمة وسائل الإيداع والدفع
    el(
      'div',
      { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto' },
      el('div', {
        className: 'px-4 py-3 border-b border-slate-100 dark:border-slate-800 text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'قائمة وسائل الإيداع والدفع' : 'Deposit & Payment Methods List',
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
            el('th', { className: 'p-3 text-start', text: isAr ? 'الوسيلة' : 'Method' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الحدود ($)' : 'Limits' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الحقول' : 'Fields' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الحالة' : 'Status' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'إجراءات' : 'Actions' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
          ...(adminPaymentMethods || []).map((m) => {
            const rfArr = parseJsonArr(m.required_fields_json);
            return el(
              'tr',
              {},
              el(
                'td',
                { className: 'p-3' },
                el(
                  'div',
                  { className: 'flex items-center gap-2.5' },
                  m.image_url && isSafeImagePreviewUrl(m.image_url)
                    ? el('img', {
                        src: m.image_url,
                        alt: m.name_ar,
                        className: 'w-9 h-9 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0',
                      })
                    : el(
                        'div',
                        { className: 'w-9 h-9 rounded-lg bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0' },
                        svgIcon('wallet', 'w-4 h-4')
                      ),
                  el(
                    'div',
                    { className: 'min-w-0 space-y-0.5' },
                    el('p', { className: 'font-bold text-slate-900 dark:text-white', text: isAr ? m.name_ar : m.name_en }),
                    el(
                      'div',
                      { className: 'flex flex-wrap items-center gap-1' },
                      el('span', {
                        className: `rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          m.deposit_type === 'automatic'
                            ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        }`,
                        text: m.deposit_type === 'automatic' ? (isAr ? 'تلقائي · Sam API' : 'Auto · Sam API') : isAr ? 'يدوي' : 'Manual',
                      }),
                      el('span', {
                        className: 'rounded bg-rose-50 dark:bg-rose-950/50 px-1.5 py-0.5 text-[10px] font-mono-num font-bold text-rose-700 dark:text-rose-300',
                        text: String(m.currency_code || 'USD').toUpperCase(),
                      }),
                      m.discount_enabled
                        ? el('span', { className: 'text-[10px] font-mono-num font-semibold text-emerald-600 dark:text-emerald-400', text: `+${m.discount_percent}%` })
                        : null
                    )
                  )
                )
              ),
              el(
                'td',
                { className: 'p-3 font-mono-num' },
                (() => {
                  const mCode = String(m.currency_code || 'USD').toUpperCase();
                  const info = getCurrencyRateInfo(mCode);
                  const minUsd = Number(m.min_amount_usd || 1);
                  const maxUsd = Number(m.max_amount_usd || 50000);
                  if (mCode !== 'USD' && info.rate > 0) {
                    const minLoc = Number((minUsd * info.rate).toFixed(info.decimals)).toLocaleString('en-US', { maximumFractionDigits: info.decimals });
                    const maxLoc = Number((maxUsd * info.rate).toFixed(info.decimals)).toLocaleString('en-US', { maximumFractionDigits: info.decimals });
                    return el(
                      'div',
                      { className: 'space-y-0.5' },
                      el('p', { className: 'font-bold text-slate-900 dark:text-white', text: `${minLoc} – ${maxLoc} ${info.label}` }),
                      el('p', { className: 'text-[10px] text-slate-500 dark:text-slate-400', text: `($${minUsd} – $${maxUsd})` })
                    );
                  }
                  return el('span', { text: `$${minUsd} – $${maxUsd}` });
                })()
              ),
              el('td', {
                className: 'p-3 font-mono-num text-slate-600 dark:text-slate-300',
                text: `${rfArr.length}${m.requires_proof ? (isAr ? ' + إثبات' : ' + Proof') : ''}`,
              }),
              el(
                'td',
                { className: 'p-3' },
                el('span', {
                  className: `rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                    m.is_active
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                  }`,
                  text: m.is_active ? (isAr ? 'متاح' : 'Available') : isAr ? 'غير متاح' : 'Unavailable',
                })
              ),
              el(
                'td',
                { className: 'p-3' },
                el(
                  'div',
                  { className: 'flex items-center gap-2 whitespace-nowrap' },
                  el('button', {
                    type: 'button',
                    className: `px-2.5 py-1 rounded-lg font-semibold cursor-pointer whitespace-nowrap ${
                      m.is_active
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                    }`,
                    text: m.is_active ? (isAr ? 'تعطيل' : 'Disable') : isAr ? 'تفعيل' : 'Enable',
                    onClick: async () => {
                      try {
                        await apiFetch(`/api/admin/deposit-methods/${m.id}/toggle`, {
                          method: 'PATCH',
                          body: { is_active: !m.is_active },
                        });
                        showToast(
                          !m.is_active
                            ? isAr ? 'تم تفعيل الوسيلة (متاح)' : 'Method enabled'
                            : isAr ? 'تم تعطيل الوسيلة (غير متاح)' : 'Method disabled',
                          'success'
                        );
                        await loadAdminData();
                      } catch (err) {
                        showToast(err.message, 'error');
                      }
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-semibold cursor-pointer whitespace-nowrap',
                    text: isAr ? 'تعديل' : 'Edit',
                    onClick: () => {
                      if (pmDraft.pendingImage?.previewUrl) URL.revokeObjectURL(pmDraft.pendingImage.previewUrl);
                      pmDraft.editingId = m.id;
                      pmDraft.imageUrl = String(m.image_url || '').trim();
                      pmDraft.pendingImage = null;
                      const addrs = parseJsonArr(m.addresses_json);
                      pmDraft.addresses = addrs.length > 0 ? addrs : [{ label: '', value: '' }];
                      pmDraft.requiredFields = parseJsonArr(m.required_fields_json);
                      pmDraft.depositType = String(m.deposit_type || 'manual') === 'automatic' ? 'automatic' : 'manual';
                      pmDraft.currencyCode = String(m.currency_code || 'USD').toUpperCase();
                      pmDraft.samWalletId = String(m.sam_wallet_id || '');
                      pmDraft.samProvider = String(m.sam_provider || '');
                      pmDraft.samVerifyMode = String(m.sam_verify_mode || 'both');
                      pmDraft.samWallets = [];
                      setState({});
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'px-2.5 py-1 rounded-lg text-rose-700 dark:text-rose-400 hover:bg-rose-50 font-semibold cursor-pointer whitespace-nowrap',
                    text: isAr ? 'حذف' : 'Delete',
                    onClick: async () => {
                      await apiFetch(`/api/admin/deposit-methods/${m.id}`, { method: 'DELETE' });
                      showToast(isAr ? 'تم حذف وسيلة الإيداع' : 'Deleted', 'success');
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
}

export function renderRechargesExtendedTab() {
  const { lang, adminDeposits, adminRecharges, adminRechargesFilter, selectedAdminRecharge } = state;
  const isAr = lang === 'ar';

  // Combine adminDeposits (primary) + any legacy adminRecharges without a linked deposit_id
  const depositList = Array.isArray(adminDeposits) ? adminDeposits : [];
  const seenDepositIds = new Set(depositList.map((d) => Number(d.id)));
  const combinedRequests = [
    ...depositList.map((d) => ({
      ...d,
      _kind: 'deposit',
      _reviewUrl: `/api/admin/deposits/${d.id}/review`,
    })),
    ...(Array.isArray(adminRecharges) ? adminRecharges : [])
      .filter((tx) => !tx.deposit_id || !seenDepositIds.has(Number(tx.deposit_id)))
      .map((tx) => ({
        ...tx,
        _kind: 'recharge',
        _reviewUrl: `/api/admin/recharges/${tx.id}`,
      })),
  ];

  const searchInput = el('input', {
    type: 'text',
    value: adminRechargesFilter.search || '',
    placeholder: isAr ? 'بحث بالاسم، البريد، اسم المستخدم، المرجع، أو الوسيلة...' : 'Search name, username, email, reference, method...',
    className:
      'flex-1 min-w-[200px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs text-slate-900 dark:text-white',
  });

  const filtered = combinedRequests.filter((tx) => {
    if (adminRechargesFilter.status !== 'all' && tx.status !== adminRechargesFilter.status) return false;
    const q = (adminRechargesFilter.search || '').trim().toLowerCase();
    if (q) {
      const hay = `${tx.full_name || ''} ${tx.username || ''} ${tx.email || ''} ${tx.payment_method || ''} ${tx.reference_code || ''} ${tx.note || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const renderDetailPanel = (tx) => {
    let customObj = {};
    try {
      const parsed = JSON.parse(tx.custom_fields_json || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        customObj = parsed;
      }
    } catch {
      customObj = {};
    }
    const customEntries = Object.entries(customObj);

    const rejectionReasonInput = el('input', {
      type: 'text',
      value: tx.rejection_reason || '',
      placeholder: isAr ? 'سبب الرفض الذي سيظهر للمستخدم (مطلوب عند الرفض أو اختياري)...' : 'Rejection reason shown to user...',
      className:
        'w-full rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/40 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
    });
    const adminNoteInput = el('input', {
      type: 'text',
      value: tx.note || '',
      placeholder: isAr ? 'ملاحظة داخلية للإدارة عند القبول/الرفض (اختياري)' : 'Admin note',
      className:
        'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
    });

    const reviewUrl = tx._reviewUrl || `/api/admin/recharges/${tx.id}`;

    return el(
      'div',
      {
        className:
          'rounded-2xl border border-[#881337]/30 dark:border-rose-500/40 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-sm',
      },
      el(
        'div',
        { className: 'flex items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3' },
        el(
          'div',
          {},
          el('h3', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: `${isAr ? 'مراجعة طلب الإيداع' : 'Deposit Request'} #${tx.id} — ${tx.full_name || ''} (@${tx.username})`,
          }),
          tx.email
            ? el('p', {
                dir: 'ltr',
                className: 'text-[11px] font-mono-num text-slate-500 dark:text-slate-400 mt-0.5',
                text: `${tx.email} · ${tx.created_at}`,
              })
            : null
        ),
        el('button', {
          type: 'button',
          className: 'px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer whitespace-nowrap',
          text: isAr ? 'إغلاق' : 'Close',
          onClick: () => setState({ selectedAdminRecharge: null }),
        })
      ),

      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs' },
        el(
          'div',
          {},
          el('p', { className: 'text-slate-500', text: isAr ? 'المبلغ' : 'Amount' }),
          el('p', { className: 'font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(tx.amount_usd).toFixed(2)} USD` }),
          tx.deposit_currency && tx.deposit_currency !== 'USD' && Number(tx.local_amount) > 0
            ? el('p', {
                className: 'font-mono-num text-[11px] text-slate-600 dark:text-slate-300',
                text: `${Number(tx.local_amount)} ${tx.deposit_currency}`,
              })
            : null
        ),
        el('div', {}, el('p', { className: 'text-slate-500', text: isAr ? 'الوسيلة' : 'Method' }), el('p', { className: 'font-bold text-slate-900 dark:text-white', text: tx.payment_method })),
        el('div', {}, el('p', { className: 'text-slate-500', text: isAr ? 'رقم المرجع' : 'Reference' }), el('p', { className: 'font-mono-num font-bold text-slate-900 dark:text-white break-all', text: tx.reference_code })),
        el(
          'div',
          {},
          el('p', { className: 'text-slate-500', text: isAr ? 'الحالة' : 'Status' }),
          el('p', { className: 'font-bold text-slate-900 dark:text-white', text: tx.status }),
          tx.sam_invoice_id || tx.sam_tx_id
            ? el('span', {
                className: 'inline-block mt-0.5 rounded bg-rose-100 dark:bg-rose-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300',
                text: `Sam API · ${tx.sam_status || tx.status}`,
              })
            : null
        )
      ),

      // Custom Fields (auto-detect image URLs & render thumbnail + open link)
      customEntries.length > 0
        ? el(
            'div',
            { className: 'rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3.5 space-y-3' },
            el('p', {
              className: 'text-xs font-bold text-slate-700 dark:text-slate-200',
              text: isAr ? 'الحقول الإضافية المرسلة من المستخدم:' : 'Submitted Custom Fields:',
            }),
            el(
              'div',
              { className: 'grid grid-cols-1 sm:grid-cols-2 gap-3' },
              ...customEntries.map(([k, v]) => {
                const valStr = String(v ?? '').trim();
                const isImg = isLikelyImageUrl(valStr);
                return el(
                  'div',
                  { className: 'rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 p-2.5 space-y-1.5 text-xs' },
                  el('p', { className: 'text-[11px] font-bold text-slate-500 dark:text-slate-400', text: k }),
                  isImg
                    ? el(
                        'div',
                        { className: 'space-y-1.5' },
                        el(
                          'a',
                          {
                            href: valStr,
                            target: '_blank',
                            rel: 'noopener noreferrer',
                            className: 'block',
                          },
                          el('img', {
                            src: valStr,
                            alt: k,
                            loading: 'lazy',
                            className: 'max-h-40 rounded-lg border border-slate-200 dark:border-slate-700 object-contain',
                          })
                        ),
                        el('a', {
                          href: valStr,
                          target: '_blank',
                          rel: 'noopener noreferrer',
                          className: 'inline-block text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline',
                          text: isAr ? 'فتح الصورة بالحجم الكامل ↗' : 'Open Full Size ↗',
                        })
                      )
                    : el('p', {
                        className: 'font-mono-num text-slate-900 dark:text-white break-words',
                        text: valStr || '—',
                      })
                );
              })
            )
          )
        : null,

      // Proof Image
      tx.proof_url && isSafeHref(tx.proof_url, false)
        ? el(
            'div',
            { className: 'space-y-1.5' },
            el('p', { className: 'text-xs font-semibold text-slate-500', text: isAr ? 'صورة إثبات التحويل:' : 'Transfer Proof:' }),
            el(
              'a',
              {
                href: tx.proof_url,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'inline-block',
              },
              el('img', {
                src: tx.proof_url,
                alt: 'Proof',
                loading: 'lazy',
                decoding: 'async',
                className: 'max-h-56 rounded-xl border border-slate-200 dark:border-slate-700 object-contain',
              })
            ),
            el(
              'div',
              {},
              el('a', {
                href: tx.proof_url,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline',
                text: isAr ? 'فتح الإثبات بالحجم الكامل ↗' : 'Open Full Size ↗',
              })
            )
          )
        : null,

      tx.status === 'rejected' && tx.rejection_reason
        ? el(
            'div',
            {
              className:
                'rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-800 dark:text-rose-200',
            },
            el('span', { className: 'font-bold', text: isAr ? 'سبب الرفض المسجل: ' : 'Saved Rejection Reason: ' }),
            el('span', { text: tx.rejection_reason })
          )
        : null,

      tx.status === 'pending'
        ? el(
            'div',
            { className: 'space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800' },
            el('div', { className: 'grid grid-cols-1 sm:grid-cols-2 gap-3' },
              el('div', {},
                el('label', { className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1', text: isAr ? 'ملاحظة الإدارة (اختياري)' : 'Admin Note (optional)' }),
                adminNoteInput
              ),
              el('div', {},
                el('label', { className: 'block text-[11px] font-semibold text-rose-600 dark:text-rose-400 mb-1', text: isAr ? 'سبب الرفض (يظهر للمستخدم عند الرفض)' : 'Rejection Reason (visible to user)' }),
                rejectionReasonInput
              )
            ),
            el(
              'div',
              { className: 'flex flex-wrap gap-2' },
              el('button', {
                type: 'button',
                className: 'px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
                text: isAr ? 'قبول وإضافة الرصيد تلقائياً' : 'Approve & Auto-Credit',
                onClick: async () => {
                  try {
                    await apiFetch(reviewUrl, {
                      method: 'PATCH',
                      body: { status: 'approved', note: adminNoteInput.value.trim() },
                    });
                    setState({ selectedAdminRecharge: null });
                    showToast(isAr ? 'تم قبول الإيداع وإضافة الرصيد بنجاح' : 'Approved and credited', 'success');
                    await loadAdminData();
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              }),
              el('button', {
                type: 'button',
                className: 'px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
                text: isAr ? 'رفض الطلب' : 'Reject Request',
                onClick: async () => {
                  try {
                    const reason = rejectionReasonInput.value.trim();
                    await apiFetch(reviewUrl, {
                      method: 'PATCH',
                      body: {
                        status: 'rejected',
                        note: adminNoteInput.value.trim(),
                        rejection_reason: reason,
                      },
                    });
                    setState({ selectedAdminRecharge: null });
                    showToast(isAr ? 'تم رفض طلب الإيداع' : 'Rejected', 'success');
                    await loadAdminData();
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            )
          )
        : null
    );
  };

  return el(
    'div',
    { className: 'space-y-4' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3',
        onSubmit: (e) => {
          e.preventDefault();
          setState({ adminRechargesFilter: { ...adminRechargesFilter, search: searchInput.value } });
        },
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        searchInput,
        el('button', {
          type: 'submit',
          className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
          text: isAr ? 'بحث/فلترة' : 'Search/Filter',
        }),
        el('button', {
          type: 'button',
          className: 'px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap',
          text: isAr ? 'إعادة تعيين' : 'Reset',
          onClick: () => setState({ adminRechargesFilter: { status: 'all', search: '' }, selectedAdminRecharge: null }),
        })
      ),
      el(
        'div',
        { className: 'flex flex-wrap gap-2' },
        ...[
          { id: 'all', label: isAr ? 'الكل' : 'All' },
          { id: 'pending', label: isAr ? 'معلق' : 'Pending' },
          { id: 'approved', label: isAr ? 'مقبول' : 'Approved' },
          { id: 'rejected', label: isAr ? 'مرفوض' : 'Rejected' },
        ].map((tab) =>
          el('button', {
            type: 'button',
            className: `px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap ${
              adminRechargesFilter.status === tab.id
                ? 'bg-[#881337] text-white dark:bg-rose-700'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`,
            text: tab.label,
            onClick: () => setState({ adminRechargesFilter: { ...adminRechargesFilter, status: tab.id } }),
          })
        )
      )
    ),

    selectedAdminRecharge ? renderDetailPanel(selectedAdminRecharge) : null,

    filtered.length === 0
      ? el('p', {
          className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500',
          text: isAr ? 'لا توجد طلبات إيداع مطابقة.' : 'No matching deposit requests.',
        })
      : el(
          'div',
          { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800' },
          ...filtered.map((tx) =>
            el(
              'div',
              { className: 'p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3' },
              el(
                'div',
                { className: 'space-y-1 min-w-0' },
                el('p', {
                  className: 'text-sm font-bold text-slate-900 dark:text-white',
                  text: `${tx.full_name || ''} (@${tx.username}) · $${Number(tx.amount_usd).toFixed(2)} USD${
                    tx.deposit_currency && tx.deposit_currency !== 'USD' && Number(tx.local_amount) > 0
                      ? ` (${Number(tx.local_amount)} ${tx.deposit_currency})`
                      : ''
                  }`,
                }),
                el('p', {
                  className: 'text-xs text-slate-500 dark:text-slate-400',
                  text: `${tx.payment_method} — ${tx.reference_code} · ${tx.created_at}`,
                }),
                tx.sam_invoice_id || tx.sam_tx_id
                  ? el('span', {
                      className: 'inline-block rounded bg-rose-100 dark:bg-rose-950/60 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300',
                      text: `Sam API · ${tx.sam_status || tx.status}`,
                    })
                  : null,
                tx.status === 'rejected' && tx.rejection_reason
                  ? el('p', {
                      className: 'text-[11px] font-semibold text-rose-600 dark:text-rose-400',
                      text: `${isAr ? 'سبب الرفض:' : 'Reason:'} ${tx.rejection_reason}`,
                    })
                  : null
              ),
              el(
                'div',
                { className: 'flex items-center gap-2 shrink-0' },
                el('span', {
                  className: `rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                    tx.status === 'approved'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : tx.status === 'rejected'
                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  }`,
                  text:
                    tx.status === 'approved'
                      ? isAr ? 'مقبول' : 'Approved'
                      : tx.status === 'rejected'
                        ? isAr ? 'مرفوض' : 'Rejected'
                        : isAr ? 'معلق' : 'Pending',
                }),
                el('button', {
                  type: 'button',
                  className: 'px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-[#881337] hover:text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
                  text: isAr ? 'عرض ومراجعة' : 'Review',
                  onClick: () => setState({ selectedAdminRecharge: tx }),
                })
              )
            )
          )
        )
  );
}

export function renderStoreCardsTab() {
  const { lang, adminStoreCards } = state;
  const isAr = lang === 'ar';

  const amountInput = el('input', {
    type: 'number',
    step: '0.01',
    min: '0.5',
    required: true,
    placeholder: isAr ? 'قيمة البطاقة ($)' : 'Amount ($)',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const countInput = el('input', {
    type: 'number',
    min: '1',
    max: '50',
    value: '1',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const customCodeInput = el('input', {
    type: 'text',
    dir: 'ltr',
    placeholder: isAr ? 'كود مخصص (اختياري لبطاقة واحدة)' : 'Custom code (optional)',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const noteInput = el('input', {
    type: 'text',
    placeholder: isAr ? 'ملاحظة (اختياري)' : 'Note (optional)',
    className:
      'w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });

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
            const res = await apiFetch('/api/admin/store-cards', {
              method: 'POST',
              body: {
                amount_usd: Number(amountInput.value),
                count: Number(countInput.value || 1),
                card_code: customCodeInput.value.trim(),
                note: noteInput.value.trim(),
              },
            });
            showToast(
              isAr ? `تم إنشاء ${res.count} بطاقة بنجاح` : `Generated ${res.count} card(s)`,
              'success'
            );
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el('h2', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'إنشاء بطاقات المتجر (قسائم شحن الرصيد)' : 'Generate JOZEF CARD Cards',
      }),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-4 gap-3' },
        amountInput,
        countInput,
        customCodeInput,
        noteInput
      ),
      el('button', {
        type: 'submit',
        className: 'px-5 py-2.5 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer',
        text: isAr ? 'إنشاء البطاقات' : 'Generate Cards',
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
            el('th', { className: 'p-3 text-start', text: isAr ? 'كود البطاقة' : 'Card Code' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'القيمة' : 'Amount' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الحالة' : 'Status' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المستخدم' : 'Used By' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'إجراءات' : 'Actions' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
          ...(adminStoreCards || []).map((c) =>
            el(
              'tr',
              {},
              el(
                'td',
                { className: 'p-3' },
                el('code', { dir: 'ltr', className: 'font-mono-num font-bold text-slate-900 dark:text-white', text: c.card_code })
              ),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(c.amount_usd).toFixed(2)}` }),
              el(
                'td',
                { className: 'p-3' },
                el('span', {
                  className: `rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                    c.is_used
                      ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  }`,
                  text: c.is_used ? (isAr ? 'مستخدمة' : 'Used') : isAr ? 'متاحة' : 'Available',
                })
              ),
              el('td', { className: 'p-3 text-slate-500', text: c.used_by_username ? `@${c.used_by_username}` : '—' }),
              el(
                'td',
                { className: 'p-3' },
                el('div', { className: 'flex items-center gap-2 whitespace-nowrap' },
                  el('button', {
                    type: 'button',
                    className: 'text-rose-600 font-semibold cursor-pointer',
                    text: isAr ? 'نسخ' : 'Copy',
                    onClick: async () => {
                      await navigator.clipboard.writeText(c.card_code);
                      showToast(isAr ? 'تم النسخ' : 'Copied', 'success');
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'text-rose-600 font-semibold cursor-pointer',
                    text: isAr ? 'حذف' : 'Delete',
                    onClick: async () => {
                      await apiFetch(`/api/admin/store-cards/${c.id}`, { method: 'DELETE' });
                      await loadAdminData();
                    },
                  })
                )
              )
            )
          )
        )
      )
    )
  );
}

export function renderProfitsTab() {
  const { lang, adminProfits, adminProfitsFilter } = state;
  const isAr = lang === 'ar';
  const sum = adminProfits?.summary || {};
  const rows = adminProfits?.rows || [];

  const fromInput = el('input', {
    type: 'date',
    value: adminProfitsFilter.from || '',
    className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const toInput = el('input', {
    type: 'date',
    value: adminProfitsFilter.to || '',
    className: 'rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const searchInput = el('input', {
    type: 'text',
    value: adminProfitsFilter.q || '',
    placeholder: isAr ? 'اسم المنتج أو رقم الطلب...' : 'Product or order code...',
    className: 'flex-1 min-w-[180px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white',
  });

  const kpis = [
    { label: isAr ? 'إجمالي الأرباح الصافية' : 'Total Net Profit', val: `$${Number(sum.total_net_profit_usd || 0).toFixed(2)}`, cls: 'text-emerald-700 dark:text-emerald-400' },
    { label: isAr ? 'إجمالي التكلفة' : 'Total Cost', val: `$${Number(sum.total_cost_usd || 0).toFixed(2)}`, cls: 'text-rose-700 dark:text-rose-400' },
    { label: isAr ? 'إجمالي المبيعات' : 'Total Sales', val: `$${Number(sum.total_sales_usd || 0).toFixed(2)}`, cls: 'text-rose-700 dark:text-rose-400' },
    { label: isAr ? 'عدد الطلبات' : 'Orders Count', val: String(sum.total_orders || 0), cls: 'text-slate-900 dark:text-white' },
    { label: isAr ? 'ربح اليوم' : 'Today Profit', val: `$${Number(sum.today_profit_usd || 0).toFixed(2)}`, cls: 'text-emerald-700 dark:text-emerald-400' },
    { label: isAr ? 'ربح الشهر الحالي' : 'Month Profit', val: `$${Number(sum.month_profit_usd || 0).toFixed(2)}`, cls: 'text-emerald-700 dark:text-emerald-400' },
    { label: isAr ? 'ربح السنة الحالية' : 'Year Profit', val: `$${Number(sum.year_profit_usd || 0).toFixed(2)}`, cls: 'text-emerald-700 dark:text-emerald-400' },
  ];

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-end gap-3',
        onSubmit: async (e) => {
          e.preventDefault();
          state.adminProfitsFilter = { from: fromInput.value, to: toInput.value, q: searchInput.value };
          await loadAdminData();
        },
      },
      el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'من تاريخ' : 'From' }), fromInput),
      el('div', {}, el('label', { className: 'block text-[11px] mb-1 text-slate-500', text: isAr ? 'إلى تاريخ' : 'To' }), toInput),
      searchInput,
      el('button', {
        type: 'submit',
        className: 'px-4 py-2 rounded-xl bg-[#881337] text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
        text: isAr ? 'تطبيق الفلاتر' : 'Apply Filters',
      }),
      el('button', {
        type: 'button',
        className: 'px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap',
        text: isAr ? 'إعادة تعيين' : 'Reset',
        onClick: async () => {
          state.adminProfitsFilter = { from: '', to: '', q: '' };
          await loadAdminData();
        },
      })
    ),

    // 7 KPI Cards
    el(
      'div',
      { className: 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3' },
      ...kpis.map((k) =>
        el(
          'div',
          { className: 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-1' },
          el('p', { className: 'text-[11px] text-slate-500 dark:text-slate-400', text: k.label }),
          el('p', { className: `text-base font-bold font-mono-num ${k.cls}`, text: k.val })
        )
      )
    ),

    // Ledger Table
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
            el('th', { className: 'p-3 text-start', text: isAr ? 'رقم الطلب' : 'Order' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المنتج' : 'Product' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المستخدم' : 'User' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المبيعات' : 'Sales' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'التكلفة' : 'Cost' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'صافي الربح' : 'Net Profit' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'التاريخ' : 'Date' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-slate-100 dark:divide-slate-800' },
          ...rows.map((r) =>
            el(
              'tr',
              {},
              el('td', { className: 'p-3 font-mono-num font-bold', text: r.order_code }),
              el('td', { className: 'p-3 font-semibold text-slate-900 dark:text-white', text: `${isAr ? r.product_name_ar : r.product_name_en} × ${r.quantity}` }),
              el('td', { className: 'p-3 text-slate-500', text: `@${r.username || ''}` }),
              el('td', { className: 'p-3 font-mono-num text-rose-700 dark:text-rose-400', text: `$${Number(r.total_price_usd).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num text-rose-700 dark:text-rose-400', text: `$${Number(r.total_cost_usd).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-400', text: `$${Number(r.net_profit_usd).toFixed(2)}` }),
              el('td', { className: 'p-3 font-mono-num text-slate-500', text: r.created_at })
            )
          )
        )
      )
    )
  );
}
