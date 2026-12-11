import { clear, el, isSafeImagePreviewUrl } from '../../dom.js';
import { formatUsdPrecise } from '../../i18n.js';
import { compressImageToWebp } from '../../imageUtils.js';
import { apiFetch, loadAdminData, setState, showToast, state, uploadCompressedImageData } from '../../state.js';

let quickVipMode = false;
const newVipDraft = {
  name: '',
  spend: '100',
  profit: '10',
  badge_url: '',
  is_hidden: false,
  pendingImage: null,
  statsAr: '',
  statsEn: '',
};

export function renderVipTiersTab() {
  const { lang, adminVipTiers } = state;
  const isAr = lang === 'ar';

  const newNameInput = el('input', {
    type: 'text',
    required: true,
    value: newVipDraft.name,
    placeholder: isAr ? 'اسم العضوية (مثال: VIP 3)' : 'Tier Name',
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      newVipDraft.name = e.target.value;
    },
  });
  const newSpendInput = el('input', {
    type: 'number',
    step: '1',
    min: '0',
    value: newVipDraft.spend,
    placeholder: isAr ? 'المبلغ المطلوب $' : 'Required Spend $',
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      newVipDraft.spend = e.target.value;
    },
  });
  const newProfitInput = el('input', {
    type: 'number',
    step: '0.1',
    value: newVipDraft.profit,
    placeholder: isAr ? 'نسبة الربح %' : 'Profit %',
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      newVipDraft.profit = e.target.value;
    },
  });
  const newBadgeInput = el('input', {
    type: 'text',
    dir: 'ltr',
    value: newVipDraft.badge_url,
    placeholder: isAr ? 'رابط صورة الشارة (أو ارفع ملفاً)' : 'Badge URL',
    className:
      'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const newBadgeStats = el('p', {
    className: `w-full text-[11px] font-mono-num text-emerald-700 dark:text-emerald-300 ${
      newVipDraft.statsAr ? '' : 'hidden'
    }`,
    text: isAr ? newVipDraft.statsAr : newVipDraft.statsEn,
  });
  const newBadgePreview = el('div', { className: 'hidden items-center gap-2.5' });
  const newBadgeFile = el('input', {
    type: 'file',
    accept: 'image/*',
    className: 'hidden',
  });

  const refreshNewBadgePreview = () => {
    const src = newVipDraft.pendingImage?.previewUrl || String(newVipDraft.badge_url || '').trim();
    if (!src || !isSafeImagePreviewUrl(src)) {
      newBadgePreview.className = 'hidden items-center gap-2.5';
      clear(newBadgePreview);
      return;
    }
    newBadgePreview.className =
      'flex items-center gap-2.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] px-2.5 py-1.5';
    newBadgePreview.replaceChildren(
      el('img', {
        src,
        alt: 'VIP Badge Preview',
        loading: 'lazy',
        decoding: 'async',
        className: 'w-9 h-9 rounded-lg object-cover border border-sky-200 dark:border-slate-700 shrink-0',
      }),
      el('span', {
        className: 'text-[11px] font-semibold text-slate-700 dark:text-slate-200',
        text: newVipDraft.pendingImage
          ? isAr
            ? 'شارة WebP جاهزة'
            : 'Compressed WebP ready'
          : isAr
            ? 'معاينة الشارة'
            : 'Badge preview',
      }),
      el('button', {
        type: 'button',
        className:
          'px-2 py-0.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[11px] font-semibold text-rose-700 dark:text-rose-300 cursor-pointer',
        text: isAr ? 'إزالة' : 'Remove',
        onClick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (newVipDraft.pendingImage?.previewUrl) {
            URL.revokeObjectURL(newVipDraft.pendingImage.previewUrl);
          }
          newVipDraft.pendingImage = null;
          newVipDraft.badge_url = '';
          newVipDraft.statsAr = '';
          newVipDraft.statsEn = '';
          newBadgeInput.value = '';
          newBadgeFile.value = '';
          newBadgeStats.textContent = '';
          newBadgeStats.classList.add('hidden');
          refreshNewBadgePreview();
        },
      })
    );
  };

  newBadgeInput.addEventListener('input', (e) => {
    newVipDraft.badge_url = e.target.value;
    if (newVipDraft.pendingImage?.previewUrl) {
      URL.revokeObjectURL(newVipDraft.pendingImage.previewUrl);
    }
    newVipDraft.pendingImage = null;
    refreshNewBadgePreview();
  });

  newBadgeFile.addEventListener('change', async (e) => {
    e.stopPropagation();
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const compressed = await compressImageToWebp(f, { mode: 'card' });
      if (newVipDraft.pendingImage?.previewUrl) {
        URL.revokeObjectURL(newVipDraft.pendingImage.previewUrl);
      }
      newVipDraft.pendingImage = compressed;
      newVipDraft.statsAr = compressed.summaryAr;
      newVipDraft.statsEn = compressed.summaryEn;
      newBadgeStats.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
      newBadgeStats.classList.remove('hidden');
      refreshNewBadgePreview();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      newBadgeFile.value = '';
    }
  });

  refreshNewBadgePreview();

  const newHiddenCb = el('input', {
    type: 'checkbox',
    checked: newVipDraft.is_hidden,
    onChange: (e) => {
      newVipDraft.is_hidden = e.target.checked;
    },
  });

  const addVipSubmitBtn = el('button', {
    type: 'submit',
    className: 'px-5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
    text: isAr ? 'إضافة' : 'Add',
  });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3' },
      el('h2', {
        className: 'text-base font-bold text-slate-900 dark:text-white',
        text: isAr ? 'إدارة العضويات المميزة (VIP)' : 'VIP Memberships Management',
      }),
      el('button', {
        type: 'button',
        className: `px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap ${
          quickVipMode ? 'bg-emerald-600 text-white' : 'bg-[#0284C7] hover:bg-[#0EA5E9] text-white'
        }`,
        text: isAr ? 'إدارة سريعة للعضويات' : 'Quick Manage Memberships',
        onClick: () => {
          quickVipMode = !quickVipMode;
          setState({});
        },
      })
    ),

    // Add VIP Tier Form
    el(
      'form',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          addVipSubmitBtn.disabled = true;
          try {
            let finalBadgeUrl = newBadgeInput.value.trim();
            if (newVipDraft.pendingImage) {
              addVipSubmitBtn.textContent = isAr ? 'جاري رفع الشارة...' : 'Uploading...';
              finalBadgeUrl = await uploadCompressedImageData(newVipDraft.pendingImage, { silent: true });
              if (newVipDraft.pendingImage.previewUrl) {
                URL.revokeObjectURL(newVipDraft.pendingImage.previewUrl);
              }
              newVipDraft.pendingImage = null;
            }
            await apiFetch('/api/admin/vip-tiers', {
              method: 'POST',
              body: {
                name_ar: newNameInput.value.trim(),
                name_en: newNameInput.value.trim(),
                required_spend_usd: Number(newSpendInput.value || 0),
                profit_percent: Number(newProfitInput.value || 0),
                badge_url: finalBadgeUrl,
                is_hidden: newHiddenCb.checked,
              },
            });
            newVipDraft.name = '';
            newVipDraft.spend = '100';
            newVipDraft.profit = '10';
            newVipDraft.badge_url = '';
            newVipDraft.is_hidden = false;
            newVipDraft.statsAr = '';
            newVipDraft.statsEn = '';
            showToast(isAr ? 'تمت إضافة العضوية بنجاح' : 'VIP tier added', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            addVipSubmitBtn.disabled = false;
            addVipSubmitBtn.textContent = isAr ? 'إضافة' : 'Add';
          }
        },
      },
      el('h3', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? '+ إضافة عضوية جديدة' : '+ Add New VIP Tier',
      }),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3' },
        newNameInput,
        newSpendInput,
        newProfitInput
      ),
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        newBadgeInput,
        newBadgeFile,
        el('button', {
          type: 'button',
          className:
            'px-3 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap',
          text: isAr ? 'رفع صورة الشارة' : 'Upload Badge',
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            newBadgeFile.click();
          },
        }),
        el(
          'label',
          { className: 'inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer' },
          newHiddenCb,
          el('span', { text: isAr ? 'مخفية (لا تُفتح تلقائياً)' : 'Hidden (manual assignment only)' })
        ),
        newBadgePreview,
        newBadgeStats
      ),
      addVipSubmitBtn
    ),

    // Editable VIP Tiers Table
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto',
      },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          {
            className:
              'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300 border-b border-sky-200 dark:border-slate-800',
          },
          el(
            'tr',
            {},
            el('th', { className: 'p-3 text-start', text: isAr ? 'الاسم' : 'Name' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'المبلغ المطلوب $' : 'Required $' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'نسبة الربح %' : 'Profit %' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'مخفية؟' : 'Hidden?' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'صورة الشارة' : 'Badge' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الأساسية للمستخدمين الجدد' : 'Default Tier' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'إجراءات' : 'Actions' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
          ...(adminVipTiers || []).map((tier) => {
            let pendingRowBadge = null;
            const nameIn = el('input', {
              type: 'text',
              value: tier.name_ar,
              className:
                'w-28 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs text-slate-900 dark:text-white',
            });
            const spendIn = el('input', {
              type: 'number',
              step: '1',
              value: tier.required_spend_usd,
              className:
                'w-24 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs font-mono-num text-slate-900 dark:text-white',
            });
            const profitIn = el('input', {
              type: 'number',
              step: '0.1',
              value: tier.profit_percent,
              className:
                'w-20 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs font-mono-num text-slate-900 dark:text-white',
            });
            const hiddenIn = el('input', { type: 'checkbox', checked: Boolean(tier.is_hidden) });
            const rowThumbImg = el('img', {
              src: tier.badge_url && isSafeImagePreviewUrl(tier.badge_url) ? tier.badge_url : '',
              alt: '',
              loading: 'lazy',
              decoding: 'async',
              className: `${
                tier.badge_url && isSafeImagePreviewUrl(tier.badge_url) ? '' : 'hidden '
              }w-6 h-6 rounded object-cover shrink-0`,
            });
            const badgeIn = el('input', {
              type: 'text',
              value: tier.badge_url || '',
              className:
                'w-32 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs font-mono-num text-slate-900 dark:text-white',
              onInput: (e) => {
                if (pendingRowBadge?.previewUrl) {
                  URL.revokeObjectURL(pendingRowBadge.previewUrl);
                }
                pendingRowBadge = null;
                const val = e.target.value.trim();
                if (val && isSafeImagePreviewUrl(val)) {
                  rowThumbImg.src = val;
                  rowThumbImg.classList.remove('hidden');
                } else {
                  rowThumbImg.classList.add('hidden');
                }
              },
            });
            const rowBadgeStats = el('span', {
              className: 'hidden block text-[10px] font-mono-num text-emerald-700 dark:text-emerald-300 mt-1',
            });
            const badgeFile = el('input', {
              type: 'file',
              accept: 'image/*',
              className: 'hidden',
              onChange: async (e) => {
                e.stopPropagation();
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  const compressed = await compressImageToWebp(f, { mode: 'card' });
                  if (pendingRowBadge?.previewUrl) {
                    URL.revokeObjectURL(pendingRowBadge.previewUrl);
                  }
                  pendingRowBadge = compressed;
                  rowThumbImg.src = compressed.previewUrl;
                  rowThumbImg.classList.remove('hidden');
                  rowBadgeStats.textContent = `${compressed.beforeLabel} ← ${compressed.afterLabel} (${compressed.formatLabel})`;
                  rowBadgeStats.classList.remove('hidden');
                } catch (err) {
                  showToast(err.message, 'error');
                } finally {
                  badgeFile.value = '';
                }
              },
            });

            return el(
              'tr',
              { className: 'hover:bg-sky-50/70 dark:hover:bg-slate-800/50' },
              el('td', { className: 'p-3' }, nameIn),
              el('td', { className: 'p-3' }, spendIn),
              el('td', { className: 'p-3' }, profitIn),
              el('td', { className: 'p-3 text-center' }, hiddenIn),
              el(
                'td',
                { className: 'p-3' },
                el(
                  'div',
                  { className: 'flex items-center gap-1.5' },
                  rowThumbImg,
                  badgeIn,
                  badgeFile,
                  el('button', {
                    type: 'button',
                    className: 'px-2 py-1 rounded bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] cursor-pointer whitespace-nowrap',
                    text: isAr ? 'رفع' : 'Upload',
                    onClick: (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      badgeFile.click();
                    },
                  })
                ),
                rowBadgeStats
              ),
              el(
                'td',
                { className: 'p-3' },
                tier.is_default
                  ? el('span', {
                      className:
                        'rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-bold',
                      text: isAr ? 'الأساسية ✓' : 'Default ✓',
                    })
                  : el('button', {
                      type: 'button',
                      className:
                        'px-2.5 py-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer whitespace-nowrap',
                      text: isAr ? 'تعيين كأساسية' : 'Set Default',
                      onClick: async () => {
                        await apiFetch(`/api/admin/vip-tiers/${tier.id}`, {
                          method: 'PATCH',
                          body: { is_default: true },
                        });
                        await loadAdminData();
                      },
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
                    className: 'px-2.5 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white font-semibold cursor-pointer',
                    text: isAr ? 'حفظ التغييرات' : 'Save',
                    onClick: async () => {
                      try {
                        let finalRowBadgeUrl = badgeIn.value.trim();
                        if (pendingRowBadge) {
                          finalRowBadgeUrl = await uploadCompressedImageData(pendingRowBadge, { silent: true });
                          if (pendingRowBadge.previewUrl) {
                            URL.revokeObjectURL(pendingRowBadge.previewUrl);
                          }
                          pendingRowBadge = null;
                        }
                        await apiFetch(`/api/admin/vip-tiers/${tier.id}`, {
                          method: 'PATCH',
                          body: {
                            name_ar: nameIn.value.trim(),
                            name_en: nameIn.value.trim(),
                            required_spend_usd: Number(spendIn.value || 0),
                            profit_percent: Number(profitIn.value || 0),
                            badge_url: finalRowBadgeUrl,
                            is_hidden: hiddenIn.checked,
                          },
                        });
                        showToast(isAr ? 'تم حفظ العضوية' : 'Saved', 'success');
                        await loadAdminData();
                      } catch (err) {
                        showToast(err.message, 'error');
                      }
                    },
                  }),
                  !tier.is_default
                    ? el('button', {
                        type: 'button',
                        className: 'px-2.5 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold cursor-pointer',
                        text: isAr ? 'حذف' : 'Delete',
                        onClick: async () => {
                          if (pendingRowBadge?.previewUrl) {
                            URL.revokeObjectURL(pendingRowBadge.previewUrl);
                          }
                          await apiFetch(`/api/admin/vip-tiers/${tier.id}`, { method: 'DELETE' });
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
    )
  );
}

let vipRateSearch = '';

export function renderVipProductsTab() {
  const { lang, adminProducts, adminVipTiers, adminVipRates, categories } = state;
  const isAr = lang === 'ar';

  const prodSelect = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    ...(adminProducts || []).map((p) => el('option', { value: p.id, text: isAr ? p.name_ar : p.name_en }))
  );
  const prodVipSelect = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    ...(adminVipTiers || []).map((v) => el('option', { value: v.id, text: isAr ? v.name_ar : v.name_en }))
  );
  const prodPctInput = el('input', {
    type: 'number',
    step: '0.1',
    value: '10',
    placeholder: isAr ? 'نسبة الربح %' : 'Profit %',
    className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const catSelect = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    ...(categories || []).map((c) => el('option', { value: c.id, text: isAr ? c.name_ar : c.name_en }))
  );
  const catVipSelect = el(
    'select',
    { className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white' },
    ...(adminVipTiers || []).map((v) => el('option', { value: v.id, text: isAr ? v.name_ar : v.name_en }))
  );
  const catPctInput = el('input', {
    type: 'number',
    step: '0.1',
    value: '8',
    placeholder: isAr ? 'نسبة الربح %' : 'Profit %',
    className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const tbodyEl = el('tbody', {
    className: 'divide-y divide-sky-100 dark:divide-slate-800',
  });

  const renderVipRateRows = () => {
    const q = vipRateSearch.trim().toLowerCase();
    const filteredRates = (adminVipRates || []).filter((r) =>
      !q ? true : `${r.product_name_ar} ${r.vip_name_ar}`.toLowerCase().includes(q)
    );
    tbodyEl.replaceChildren(
      ...filteredRates.map((r) => {
        const cost = Number(r.cost_usd || r.price_usd * 0.85);
        const vipPrice = cost * (1 + Number(r.profit_percent) / 100);
        return el(
          'tr',
          { className: 'hover:bg-sky-50/70 dark:hover:bg-slate-800/50' },
          el('td', { className: 'p-3 font-bold text-slate-900 dark:text-white', text: r.product_name_ar }),
          el('td', { className: 'p-3 text-slate-600 dark:text-slate-300', text: r.vip_name_ar }),
          el('td', { className: 'p-3 font-mono-num text-slate-600 dark:text-slate-300', text: formatUsdPrecise(cost) }),
          el('td', { className: 'p-3 font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]', text: `${r.profit_percent}%` }),
          el('td', { className: 'p-3 font-mono-num font-bold text-emerald-700 dark:text-emerald-300', text: formatUsdPrecise(vipPrice) })
        );
      })
    );
  };

  renderVipRateRows();

  const searchInput = el('input', {
    type: 'text',
    value: vipRateSearch,
    placeholder: isAr ? 'بحث في المنتجات المخصصة...' : 'Filter customized products...',
    className: 'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      vipRateSearch = e.target.value;
      renderVipRateRows();
    },
  });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'div',
      { className: 'grid grid-cols-1 lg:grid-cols-2 gap-4' },
      el(
        'form',
        {
          className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
          onSubmit: async (e) => {
            e.preventDefault();
            await apiFetch('/api/admin/vip-products', {
              method: 'POST',
              body: {
                product_id: Number(prodSelect.value),
                vip_tier_id: Number(prodVipSelect.value),
                profit_percent: Number(prodPctInput.value),
              },
            });
            showToast(isAr ? 'تم حفظ نسبة الربح للمنتج' : 'Product VIP rate saved', 'success');
            await loadAdminData();
          },
        },
        el('h3', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: isAr ? 'تحديد نسبة ربح VIP لمنتج محدد' : 'Set Product VIP Profit %' }),
        prodSelect,
        el('div', { className: 'grid grid-cols-2 gap-2.5' }, prodVipSelect, prodPctInput),
        el('button', {
          type: 'submit',
          className: 'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'حفظ نسبة الربح للمنتج' : 'Save Product Rate',
        })
      ),

      el(
        'form',
        {
          className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
          onSubmit: async (e) => {
            e.preventDefault();
            const res = await apiFetch('/api/admin/vip-products/category', {
              method: 'POST',
              body: {
                category_id: Number(catSelect.value),
                vip_tier_id: Number(catVipSelect.value),
                profit_percent: Number(catPctInput.value),
              },
            });
            showToast(
              isAr ? `تم تطبيق النسبة على ${res.updated_count} منتج في القسم` : `Updated ${res.updated_count} products`,
              'success'
            );
            await loadAdminData();
          },
        },
        el('h3', { className: 'text-sm font-bold text-slate-900 dark:text-white', text: isAr ? 'تطبيق نسبة ربح VIP على قسم كامل' : 'Apply VIP Rate to Category' }),
        catSelect,
        el('div', { className: 'grid grid-cols-2 gap-2.5' }, catVipSelect, catPctInput),
        el('button', {
          type: 'submit',
          className: 'px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'تطبيق على القسم بالكامل' : 'Apply to Category',
        })
      )
    ),

    el('div', { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-4 space-y-3' },
      searchInput,
      el(
        'div',
        { className: 'overflow-x-auto' },
        el(
          'table',
          { className: 'w-full text-xs text-start' },
          el(
            'thead',
            { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300 border-b border-sky-200 dark:border-slate-800' },
            el(
              'tr',
              {},
              el('th', { className: 'p-3 text-start', text: isAr ? 'المنتج' : 'Product' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'العضوية' : 'VIP Tier' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'التكلفة' : 'Cost' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'نسبة الربح %' : 'Profit %' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'السعر النهائي للعضوية' : 'VIP Price' })
            )
          ),
          tbodyEl
        )
      )
    )
  );
}

export function renderCurrenciesTab() {
  const { lang, adminCurrencies } = state;
  const isAr = lang === 'ar';

  const codeIn = el('input', {
    type: 'text',
    dir: 'ltr',
    required: true,
    placeholder: isAr ? 'الرمز (مثال: KWD)' : 'Code (e.g. KWD)',
    className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num uppercase text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const nameIn = el('input', {
    type: 'text',
    required: true,
    placeholder: isAr ? 'اسم العملة (مثال: دينار كويتي)' : 'Currency Name',
    className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const rateIn = el('input', {
    type: 'number',
    step: '0.0001',
    required: true,
    placeholder: isAr ? 'السعر مقابل 1 USD' : 'Rate per 1 USD',
    className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const symIn = el('input', {
    type: 'text',
    placeholder: isAr ? 'الرمز / الاختصار (اختياري — يعرض اسم العملة)' : 'Symbol (optional — defaults to name)',
    className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  let manualDecimalsTouched = false;
  const decimalsIn = el('input', {
    type: 'number',
    min: '0',
    max: '4',
    step: '1',
    value: '2',
    placeholder: isAr ? 'الخانات العشرية (0-4)' : 'Decimals (0-4)',
    className: 'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    onInput: () => {
      manualDecimalsTouched = true;
    },
  });
  codeIn.addEventListener('input', () => {
    if (manualDecimalsTouched) return;
    const upper = codeIn.value.trim().toUpperCase();
    decimalsIn.value = ['SYP', 'IQD', 'YER', 'LBP', 'IRR'].includes(upper) ? '0' : '2';
  });
  const hiddenCb = el('input', { type: 'checkbox' });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          const parsedDec = Math.max(0, Math.min(4, Math.floor(Number(decimalsIn.value ?? 2))));
          const rawSym = symIn.value.trim();
          const cleanCode = codeIn.value.trim().toUpperCase();
          const cleanName = nameIn.value.trim();
          try {
            const res = await apiFetch('/api/admin/currencies', {
              method: 'POST',
              body: {
                code: cleanCode,
                name_ar: cleanName,
                name_en: cleanName,
                rate_per_usd: Number(rateIn.value),
                symbol: rawSym,
                decimals: parsedDec,
                is_hidden: hiddenCb.checked,
              },
            });
            if (!rawSym && res?.currency?.id) {
              await apiFetch(`/api/admin/currencies/${res.currency.id}`, {
                method: 'PATCH',
                body: { symbol: '' },
                silent: true,
              }).catch(() => null);
            }
            codeIn.value = '';
            nameIn.value = '';
            rateIn.value = '';
            symIn.value = '';
            hiddenCb.checked = false;
            manualDecimalsTouched = false;
            decimalsIn.value = '2';
            showToast(isAr ? 'تم حفظ العملة بنجاح' : 'Currency saved', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? '+ إضافة / تحديث عملة جديدة' : '+ Add / Update Currency',
        }),
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-[#0284C7] dark:text-[#38BDF8] text-xs font-bold hover:bg-[#0284C7] hover:text-white transition-colors cursor-pointer whitespace-nowrap',
            onClick: () => setState({ modal: { type: 'admin-finance-guide' } }),
          },
          el('span', { text: '📖' }),
          el('span', {
            text: isAr ? 'دليل العملات وطرق الإيداع' : 'Currencies & Deposit Guide',
          })
        )
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3' },
        codeIn,
        nameIn,
        rateIn,
        symIn,
        el(
          'div',
          { className: 'space-y-1' },
          decimalsIn,
          el('p', {
            className: 'text-[10px] text-slate-500 dark:text-slate-400',
            text: isAr ? 'الخانات العشرية (0 لـ SYP)' : 'Decimals (0-4)',
          })
        )
      ),
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-3' },
        el(
          'label',
          { className: 'inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer' },
          hiddenCb,
          el('span', { text: isAr ? 'إخفاء من قائمة اختيار العملة للمستخدمين' : 'Hide from user currency switcher' })
        ),
        el('button', {
          type: 'submit',
          className: 'px-5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'حفظ' : 'Save',
        })
      )
    ),

    el(
      'div',
      { className: 'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-x-auto' },
      el(
        'table',
        { className: 'w-full text-xs text-start' },
        el(
          'thead',
          { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300 border-b border-sky-200 dark:border-slate-800' },
          el(
            'tr',
            {},
            el('th', { className: 'p-3 text-start', text: isAr ? 'الرمز' : 'Code' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الاسم' : 'Name' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'السعر مقابل USD' : 'Rate / USD' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الرمز المختصر (اختياري)' : 'Symbol (optional)' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'الخانات العشرية' : 'Decimals' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'مخفية؟' : 'Hidden?' }),
            el('th', { className: 'p-3 text-start', text: isAr ? 'إجراءات' : 'Actions' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
          ...(adminCurrencies || []).map((c) => {
            const nameRow = el('input', {
              type: 'text',
              value: c.name_ar,
              className: 'w-28 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs text-slate-900 dark:text-white',
            });
            const rateRow = el('input', {
              type: 'number',
              step: '0.0001',
              value: c.rate_per_usd,
              className: 'w-28 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs font-mono-num text-slate-900 dark:text-white',
            });
            const symRow = el('input', {
              type: 'text',
              value: c.symbol || '',
              placeholder: isAr ? 'تلقائي (اسم العملة)' : 'Auto (Name)',
              className: 'w-24 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
            });
            const defaultDec = ['SYP', 'IQD', 'YER'].includes(String(c.code || '').toUpperCase()) ? 0 : 2;
            const decRow = el('input', {
              type: 'number',
              min: '0',
              max: '4',
              step: '1',
              value: String(c.decimals ?? defaultDec),
              className: 'w-16 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1 text-xs font-mono-num text-slate-900 dark:text-white',
            });
            const hideRow = el('input', { type: 'checkbox', checked: Boolean(c.is_hidden) });

            return el(
              'tr',
              { className: 'hover:bg-sky-50/70 dark:hover:bg-slate-800/50' },
              el('td', { className: 'p-3 font-mono-num font-bold text-slate-900 dark:text-white', text: c.code }),
              el('td', { className: 'p-3' }, nameRow),
              el('td', { className: 'p-3' }, rateRow),
              el('td', { className: 'p-3' }, symRow),
              el('td', { className: 'p-3' }, decRow),
              el('td', { className: 'p-3 text-center' }, hideRow),
              el(
                'td',
                { className: 'p-3' },
                el(
                  'div',
                  { className: 'flex items-center gap-2 whitespace-nowrap' },
                  el('button', {
                    type: 'button',
                    className: 'px-2.5 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white font-semibold cursor-pointer',
                    text: isAr ? 'حفظ' : 'Save',
                    onClick: async () => {
                      try {
                        await apiFetch(`/api/admin/currencies/${c.id}`, {
                          method: 'PATCH',
                          body: {
                            name_ar: nameRow.value.trim(),
                            name_en: nameRow.value.trim(),
                            rate_per_usd: Number(rateRow.value),
                            symbol: symRow.value.trim(),
                            decimals: Math.max(0, Math.min(4, Math.floor(Number(decRow.value ?? defaultDec)))),
                            is_hidden: hideRow.checked,
                          },
                        });
                        showToast(isAr ? 'تم تحديث العملة' : 'Currency updated', 'success');
                        await loadAdminData();
                      } catch (err) {
                        showToast(err.message, 'error');
                      }
                    },
                  }),
                  c.code !== 'USD'
                    ? el('button', {
                        type: 'button',
                        className: 'px-2.5 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold cursor-pointer',
                        text: isAr ? 'حذف' : 'Delete',
                        onClick: async () => {
                          try {
                            await apiFetch(`/api/admin/currencies/${c.id}`, { method: 'DELETE' });
                            await loadAdminData();
                          } catch (err) {
                            showToast(err.message, 'error');
                          }
                        },
                      })
                    : null
                )
              )
            );
          })
        )
      )
    )
  );
}
