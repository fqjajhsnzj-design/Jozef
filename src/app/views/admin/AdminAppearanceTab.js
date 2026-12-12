import { clear, el, isSafeImagePreviewUrl, renderSafeRichText } from '../../dom.js';
import { compressImageToWebp } from '../../imageUtils.js';
import {
  apiFetch,
  applyThemeColors,
  cacheSiteLogoUrl,
  isValidHex,
  loadAdminData,
  setState,
  showToast,
  state,
  uploadCompressedImageData,
} from '../../state.js';
import {
  DEFAULT_LOGO_URL,
  DEFAULT_PROJECT_THEME,
  DEFAULT_THEME_COLORS,
  buildThemeConfigSnapshot,
} from '../../themeConfig.js';

const logoDraft = {
  syncedSettingsUrl: undefined,
  url: '',
  pendingImage: null,
  statsAr: '',
  statsEn: '',
};

const sliderAddDraft = {
  title_ar: '',
  subtitle_ar: '',
  image_url: '/src/assets/images/slider_gaming_vault_1795202031827.jpg',
  image_position: 'center',
  link_url: '#category:games',
  pendingImage: null,
  statsAr: '',
  statsEn: '',
};

function sanitizeRichHtmlString(rawHtml) {
  const temp = document.createElement('div');
  renderSafeRichText(temp, rawHtml);
  return temp.innerHTML;
}

// ==================== 5A. APPEARANCE, COLORS, LAYOUT & LOGO («المظهر والألوان») ====================
export function renderAppearanceTab() {
  const isAr = state.lang === 'ar';
  const settings = state.settings || {};
  const defaultTheme = settings.default_theme === 'dark' ? 'dark' : 'light';
  const colors = { ...DEFAULT_THEME_COLORS, ...(settings.theme_colors_json || {}) };
  const layout = settings.card_layout_json || {
    categories: { cols_desktop: 4, cols_mobile: 3, shape: '16:10' },
    products: { cols_desktop: 4, cols_mobile: 3, shape: '1:1' },
  };
  const activeHomeCols = [3, 4, 5].includes(Number(settings.home_columns))
    ? Number(settings.home_columns)
    : [3, 4, 5].includes(Number(layout?.categories?.cols_desktop))
      ? Number(layout.categories.cols_desktop)
      : 4;

  // 1. Default theme
  const themeSel = el(
    'select',
    {
      className:
        'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white',
    },
    el('option', { value: 'light', text: isAr ? 'الوضع الفاتح (Light)' : 'Light Theme', selected: defaultTheme === 'light' }),
    el('option', { value: 'dark', text: isAr ? 'الوضع الداكن (Dark)' : 'Dark Theme', selected: defaultTheme === 'dark' })
  );

  // 2. Comprehensive Site & Theme Colors («ألوان الموقع وملف theme.json»)
  const colorMeta = [
    { key: 'primary', group_ar: 'الهوية والأزرار', group_en: 'Brand & Buttons', label_ar: 'اللون الأساسي (Primary)', label_en: 'Primary Color', fallback: DEFAULT_THEME_COLORS.primary },
    { key: 'accent', group_ar: 'الهوية والأزرار', group_en: 'Brand & Buttons', label_ar: 'لون التمييز السماوي (Accent)', label_en: 'Accent Color', fallback: DEFAULT_THEME_COLORS.accent },
    { key: 'button_bg', group_ar: 'الهوية والأزرار', group_en: 'Brand & Buttons', label_ar: 'خلفية الأزرار (Button Bg)', label_en: 'Button Background', fallback: DEFAULT_THEME_COLORS.button_bg },
    { key: 'button_text', group_ar: 'الهوية والأزرار', group_en: 'Brand & Buttons', label_ar: 'نص الأزرار (Button Text)', label_en: 'Button Text', fallback: DEFAULT_THEME_COLORS.button_text },
    { key: 'balance', group_ar: 'الهوية والأزرار', group_en: 'Brand & Buttons', label_ar: 'لون رصيد المحفظة (Balance)', label_en: 'Balance Color', fallback: DEFAULT_THEME_COLORS.balance },
    { key: 'background', group_ar: 'الخلفيات والحدود', group_en: 'Surfaces & Borders', label_ar: 'خلفية المتجر (Background)', label_en: 'Store Background', fallback: DEFAULT_THEME_COLORS.background },
    { key: 'surface', group_ar: 'الخلفيات والحدود', group_en: 'Surfaces & Borders', label_ar: 'خلفية الأسطح (Surface)', label_en: 'Surface Color', fallback: DEFAULT_THEME_COLORS.surface },
    { key: 'card', group_ar: 'الخلفيات والحدود', group_en: 'Surfaces & Borders', label_ar: 'خلفية البطاقات (Card)', label_en: 'Card Background', fallback: DEFAULT_THEME_COLORS.card },
    { key: 'border', group_ar: 'الخلفيات والحدود', group_en: 'Surfaces & Borders', label_ar: 'لون الإطارات (Border)', label_en: 'Border Color', fallback: DEFAULT_THEME_COLORS.border },
    { key: 'outline', group_ar: 'الخلفيات والحدود', group_en: 'Surfaces & Borders', label_ar: 'لون التحديد / التوهج (Outline)', label_en: 'Outline / Glow Color', fallback: DEFAULT_THEME_COLORS.outline },
    { key: 'text', group_ar: 'النصوص والأسعار', group_en: 'Typography', label_ar: 'لون النص الأساسي (Text)', label_en: 'Primary Text', fallback: DEFAULT_THEME_COLORS.text },
    { key: 'muted_text', group_ar: 'النصوص والأسعار', group_en: 'Typography', label_ar: 'لون النص الثانوي (Muted)', label_en: 'Muted Text', fallback: DEFAULT_THEME_COLORS.muted_text },
    { key: 'category_title', group_ar: 'النصوص والأسعار', group_en: 'Typography', label_ar: 'لون عنوان القسم', label_en: 'Category Title Color', fallback: DEFAULT_THEME_COLORS.category_title },
    { key: 'product_title', group_ar: 'النصوص والأسعار', group_en: 'Typography', label_ar: 'لون اسم المنتج', label_en: 'Product Title Color', fallback: DEFAULT_THEME_COLORS.product_title },
    { key: 'product_price', group_ar: 'النصوص والأسعار', group_en: 'Typography', label_ar: 'لون سعر المنتج', label_en: 'Product Price Color', fallback: DEFAULT_THEME_COLORS.product_price },
    { key: 'spinner_arc', group_ar: 'شارة التحميل', group_en: 'Loader Spinner', label_ar: 'لون قوس شارة التحميل', label_en: 'Spinner Arc Color', fallback: DEFAULT_THEME_COLORS.spinner_arc },
    { key: 'spinner_gem', group_ar: 'شارة التحميل', group_en: 'Loader Spinner', label_ar: 'لون الجواهر السماوية', label_en: 'Sky Blue Gems Color', fallback: DEFAULT_THEME_COLORS.spinner_gem },
  ];
  const colorInputsMap = new Map();

  // 3. Card layout rows
  const renderLayoutRow = (groupKey, titleAr, titleEn, defaults) => {
    const cfg = layout[groupKey] || defaults;
    const deskSel = el(
      'select',
      {
        className:
          'rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
      },
      ...[2, 3, 4, 5, 6].map((n) =>
        el('option', { value: String(n), text: `${n} ${isAr ? 'كروت' : 'cols'}`, selected: Number(cfg.cols_desktop) === n })
      )
    );
    const mobSel = el(
      'select',
      {
        className:
          'rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
      },
      ...[1, 2, 3].map((n) =>
        el('option', { value: String(n), text: `${n} ${isAr ? 'كروت' : 'cols'}`, selected: Number(cfg.cols_mobile) === n })
      )
    );
    const shapeSel = el(
      'select',
      {
        className:
          'rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
      },
      ...(groupKey === 'categories'
        ? [
            el('option', {
              value: '16:10',
              text: isAr ? 'عريض متوازن (16:10)' : 'Balanced Wide (16:10)',
              selected: cfg.shape === '16:10' || cfg.shape === '1:1',
            }),
            el('option', {
              value: '4:3',
              text: isAr ? 'طاغي للصورة (4:3)' : 'Image-Dominant (4:3)',
              selected: cfg.shape === '4:3',
            }),
            el('option', {
              value: '16:9',
              text: isAr ? 'عريض فيديو (16:9)' : 'Wide (16:9)',
              selected: cfg.shape === '16:9',
            }),
          ]
        : [
            el('option', { value: '1:1', text: isAr ? 'مربع (1:1)' : 'Square (1:1)', selected: cfg.shape === '1:1' }),
            el('option', { value: '16:9', text: isAr ? 'عريض (16:9)' : 'Wide (16:9)', selected: cfg.shape === '16:9' }),
          ])
    );

    return el(
      'tr',
      {},
      el('td', { className: 'p-3.5 font-bold text-slate-900 dark:text-white', text: isAr ? titleAr : titleEn }),
      el('td', { className: 'p-3.5' }, deskSel),
      el('td', { className: 'p-3.5' }, mobSel),
      el('td', { className: 'p-3.5' }, shapeSel),
      el(
        'td',
        { className: 'p-3.5' },
        el('button', {
          type: 'button',
          className:
            'px-3.5 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
          text: isAr ? 'حفظ' : 'Save',
          onClick: async () => {
            try {
              const deskNum = Number(deskSel.value);
              const payload = {
                card_layout: {
                  [groupKey]: {
                    cols_desktop: deskNum,
                    cols_mobile: Number(mobSel.value),
                    shape: shapeSel.value,
                  },
                },
              };
              if (groupKey === 'categories' && [3, 4, 5].includes(deskNum)) {
                payload.home_columns = deskNum;
              }
              const res = await apiFetch('/api/admin/appearance', {
                method: 'PATCH',
                body: payload,
              });
              setState({ settings: res.settings });
              showToast(isAr ? 'تم حفظ تخطيط الكروت' : 'Card layout saved', 'success');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        })
      )
    );
  };

  // 4. Site Logo uploader
  const defaultLogo = DEFAULT_PROJECT_THEME?.logoUrl || DEFAULT_LOGO_URL;
  const currentSavedLogo = String(settings.site_logo_url || defaultLogo);
  if (logoDraft.syncedSettingsUrl !== currentSavedLogo && !logoDraft.pendingImage) {
    logoDraft.syncedSettingsUrl = currentSavedLogo;
    logoDraft.url = currentSavedLogo;
  }

  const logoUrlIn = el('input', {
    type: 'text',
    dir: 'ltr',
    value: logoDraft.url,
    placeholder: '/uploads/... or https://...',
    className:
      'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      logoDraft.url = e.target.value;
      if (logoDraft.pendingImage?.previewUrl) {
        URL.revokeObjectURL(logoDraft.pendingImage.previewUrl);
      }
      logoDraft.pendingImage = null;
      refreshLogoPreview();
    },
  });
  const logoUploadStats = el('p', {
    className: `w-full text-[11px] font-mono-num text-emerald-700 dark:text-emerald-400 ${
      logoDraft.statsAr ? '' : 'hidden'
    }`,
    text: isAr ? logoDraft.statsAr : logoDraft.statsEn,
  });
  const logoPreviewSlot = el('div', { className: 'shrink-0' });
  const logoFileIn = el('input', {
    type: 'file',
    accept: 'image/*',
    className: 'hidden',
  });

  function refreshLogoPreview() {
    const src = logoDraft.pendingImage?.previewUrl || String(logoDraft.url || defaultLogo).trim();
    if (src && isSafeImagePreviewUrl(src)) {
      logoPreviewSlot.replaceChildren(
        el('img', {
          src,
          alt: 'Logo Preview',
          loading: 'lazy',
          decoding: 'async',
          className:
            'w-14 h-14 rounded-xl border border-sky-200 dark:border-slate-700 object-contain bg-sky-50 dark:bg-[#0B0F17] p-1',
        })
      );
    } else {
      logoPreviewSlot.replaceChildren(
        el('div', {
          className:
            'w-14 h-14 rounded-xl border border-dashed border-sky-300 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] flex items-center justify-center text-[11px] text-slate-500 dark:text-slate-400',
          text: isAr ? 'افتراضي' : 'Default',
        })
      );
    }
  }

  logoFileIn.addEventListener('change', async (e) => {
    e.stopPropagation();
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageToWebp(file, { mode: 'card' });
      if (logoDraft.pendingImage?.previewUrl) {
        URL.revokeObjectURL(logoDraft.pendingImage.previewUrl);
      }
      logoDraft.pendingImage = compressed;
      logoDraft.statsAr = compressed.summaryAr;
      logoDraft.statsEn = compressed.summaryEn;
      logoUploadStats.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
      logoUploadStats.classList.remove('hidden');
      refreshLogoPreview();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      logoFileIn.value = '';
    }
  });

  refreshLogoPreview();

  return el(
    'div',
    { className: 'space-y-6' },
    // Default theme card
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 flex flex-wrap items-center justify-between gap-4',
      },
      el(
        'div',
        { className: 'space-y-0.5' },
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? 'المظهر الافتراضي للمتجر' : 'Default Store Theme',
        }),
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400',
          text: isAr
            ? 'المظهر الذي يظهر للزوار الجدد عند فتح الموقع لأول مرة.'
            : 'Initial theme applied to first-time store visitors.',
        })
      ),
      el(
        'div',
        { className: 'flex items-center gap-2' },
        themeSel,
        el('button', {
          type: 'button',
          className:
            'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors',
          text: isAr ? 'حفظ المظهر' : 'Save Theme',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/admin/appearance', {
                method: 'PATCH',
                body: { default_theme: themeSel.value },
              });
              setState({ settings: res.settings });
              showToast(isAr ? 'تم حفظ المظهر الافتراضي' : 'Default theme updated', 'success');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        })
      )
    ),

    // Site Colors Table («ألوان الموقع والنظام البصري»)
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-hidden',
      },
      el(
        'div',
        { className: 'p-4 border-b border-sky-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3' },
        el(
          'div',
          { className: 'space-y-0.5' },
          el('h3', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: isAr ? 'ألوان الموقع والنظام البصري (theme.json)' : 'Site Colors & Theme Engine (theme.json)',
          }),
          el('p', {
            className: 'text-[11px] text-slate-500 dark:text-slate-400',
            text: isAr
              ? 'يُطبّق التعديل فوراً ويُحفظ في قاعدة البيانات (وملف src/config/theme.json تلقائياً على Node أو بالتنزيل للـ Edge).'
              : 'Updates live immediately and persists to DB (+ src/config/theme.json automatically in Node or exportable for Edge).',
          })
        ),
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          el('button', {
            type: 'button',
            className:
              'px-3.5 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-bold cursor-pointer whitespace-nowrap shadow-xs transition-colors',
            text: isAr ? 'حفظ جميع الألوان' : 'Save All Colors',
            onClick: async () => {
              try {
                const payloadColors = {};
                for (const [k, refs] of colorInputsMap.entries()) {
                  payloadColors[k] = refs.hexInput.value.trim();
                }
                const res = await apiFetch('/api/admin/appearance', {
                  method: 'PATCH',
                  body: { theme_colors: payloadColors },
                });
                setState({ settings: res.settings });
                applyThemeColors();
                showToast(
                  res.persisted_to_file
                    ? isAr
                      ? 'تم حفظ الألوان في قاعدة البيانات وملف src/config/theme.json'
                      : 'Colors saved to DB and src/config/theme.json'
                    : isAr
                      ? 'تم حفظ جميع الألوان في D1 وتطبيقها مباشرة'
                      : 'All colors saved to D1 and applied live',
                  'success'
                );
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-3 py-1.5 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-[#0284C7] dark:text-[#38BDF8] text-xs font-semibold cursor-pointer whitespace-nowrap hover:bg-sky-100 dark:hover:bg-sky-900/40 transition-colors',
            text: isAr ? 'تنزيل theme.json' : 'Download theme.json',
            onClick: () => {
              const snapshotColors = {};
              for (const [k, refs] of colorInputsMap.entries()) {
                const v = refs.hexInput.value.trim().toUpperCase();
                if (isValidHex(v)) snapshotColors[k] = v;
              }
              const snapshot = buildThemeConfigSnapshot({
                ...settings,
                theme_colors_json: { ...colors, ...snapshotColors },
              });
              const blob = new Blob([`${JSON.stringify(snapshot, null, 2)}\n`], {
                type: 'application/json',
              });
              const dlUrl = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = dlUrl;
              a.download = 'theme.json';
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(dlUrl), 1000);
              showToast(isAr ? 'تم تنزيل ملف src/config/theme.json' : 'Downloaded theme.json', 'success');
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-3 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap transition-colors',
            text: isAr ? 'استعادة الألوان الافتراضية' : 'Restore Defaults',
            onClick: async () => {
              try {
                const res = await apiFetch('/api/admin/appearance', {
                  method: 'PATCH',
                  body: { theme_colors: { ...DEFAULT_THEME_COLORS } },
                });
                setState({ settings: res.settings });
                applyThemeColors();
                showToast(isAr ? 'تمت استعادة جميع الألوان الافتراضية' : 'Default colors restored', 'success');
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        )
      ),
      el(
        'div',
        { className: 'overflow-x-auto' },
        el(
          'table',
          { className: 'w-full text-xs text-start' },
          el(
            'thead',
            {
              className:
                'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-b border-sky-200 dark:border-slate-800',
            },
            el(
              'tr',
              {},
              el('th', { className: 'p-3 text-start', text: isAr ? 'الفئة' : 'Group' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'العنصر' : 'Element' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'اختيار اللون' : 'Color Picker' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'كود اللون (Hex)' : 'Hex Code' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'إجراء' : 'Action' })
            )
          ),
          el(
            'tbody',
            { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
            ...colorMeta.map((cm) => {
              const currentHex = isValidHex(colors[cm.key]) ? colors[cm.key] : cm.fallback;
              const colorPicker = el('input', {
                type: 'color',
                value: currentHex,
                className: 'w-10 h-8 rounded-lg border border-sky-200 dark:border-slate-700 cursor-pointer',
              });
              const hexInput = el('input', {
                type: 'text',
                dir: 'ltr',
                value: currentHex,
                placeholder: cm.fallback,
                className:
                  'w-28 sm:w-32 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white uppercase',
              });
              colorPicker.addEventListener('input', () => {
                hexInput.value = colorPicker.value.toUpperCase();
              });
              hexInput.addEventListener('input', () => {
                if (isValidHex(hexInput.value)) {
                  colorPicker.value = hexInput.value.trim();
                }
              });
              colorInputsMap.set(cm.key, { colorPicker, hexInput });

              return el(
                'tr',
                { className: 'hover:bg-sky-50/50 dark:hover:bg-slate-800/40' },
                el('td', {
                  className: 'p-3 text-[11px] font-semibold text-[#0284C7] dark:text-[#38BDF8] whitespace-nowrap',
                  text: isAr ? cm.group_ar : cm.group_en,
                }),
                el('td', {
                  className: 'p-3 font-bold text-slate-900 dark:text-white whitespace-nowrap',
                  text: isAr ? cm.label_ar : cm.label_en,
                }),
                el('td', { className: 'p-3' }, colorPicker),
                el('td', { className: 'p-3' }, hexInput),
                el(
                  'td',
                  { className: 'p-3' },
                  el('button', {
                    type: 'button',
                    className:
                      'px-3.5 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                    text: isAr ? 'حفظ' : 'Save',
                    onClick: async () => {
                      try {
                        const val = hexInput.value.trim();
                        const res = await apiFetch('/api/admin/appearance', {
                          method: 'PATCH',
                          body: { theme_colors: { [cm.key]: val } },
                        });
                        setState({ settings: res.settings });
                        applyThemeColors();
                        showToast(
                          res.persisted_to_file
                            ? isAr
                              ? 'تم حفظ اللون في الملف وقاعدة البيانات'
                              : 'Color saved to file & DB'
                            : isAr
                              ? 'تم حفظ اللون بنجاح'
                              : 'Color saved',
                          'success'
                        );
                      } catch (err) {
                        showToast(err.message, 'error');
                      }
                    },
                  })
                )
              );
            })
          )
        )
      )
    ),

    // Card Layout Table («تخطيط كروت الأقسام والمنتجات») + اختيار عدد الأعمدة (3 / 4 / 5)
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-hidden',
      },
      el(
        'div',
        { className: 'p-4 border-b border-sky-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3' },
        el(
          'div',
          {},
          el('h3', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: isAr ? 'تخطيط كروت الأقسام والمنتجات' : 'Categories & Products Card Layout',
          }),
          el('p', {
            className: 'text-[11px] text-slate-500 dark:text-slate-400 mt-0.5',
            text: isAr
              ? 'حدّد عدد أعمدة عرض الأقسام / الخدمات في الصفحة الرئيسية (3 أو 4 أو 5 أعمدة) ليُطبّق فوراً على المتجر.'
              : 'Choose how many columns (3, 4, or 5) appear on the Storefront Home categories & services grids.',
          })
        ),
        el(
          'div',
          { className: 'inline-flex items-center gap-1.5 rounded-xl bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800 p-1' },
          ...[3, 4, 5].map((cols) => {
            const active = activeHomeCols === cols;
            return el('button', {
              type: 'button',
              className: active
                ? 'px-3 py-1.5 rounded-lg bg-[#0284C7] text-white text-xs font-bold cursor-pointer whitespace-nowrap shadow-xs'
                : 'px-3 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
              text: isAr ? `${cols} أعمدة` : `${cols} Columns`,
              onClick: async () => {
                try {
                  const res = await apiFetch('/api/admin/appearance', {
                    method: 'PATCH',
                    body: {
                      home_columns: cols,
                      card_layout: {
                        categories: {
                          cols_desktop: cols,
                          cols_mobile: Number(layout?.categories?.cols_mobile || 3),
                          shape: layout?.categories?.shape || '16:10',
                        },
                      },
                    },
                  });
                  setState({ settings: res.settings });
                  showToast(
                    isAr ? `تم ضبط الصفحة الرئيسية على ${cols} أعمدة` : `Home layout set to ${cols} columns`,
                    'success'
                  );
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            });
          })
        )
      ),
      el(
        'div',
        { className: 'overflow-x-auto' },
        el(
          'table',
          { className: 'w-full text-xs text-start' },
          el(
            'thead',
            {
              className:
                'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 border-b border-sky-200 dark:border-slate-800',
            },
            el(
              'tr',
              {},
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'القسم' : 'Section' }),
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'أعمدة الحاسوب (Desktop)' : 'Desktop Cols' }),
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'أعمدة الهاتف (Mobile)' : 'Mobile Cols' }),
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'أبعاد الصورة' : 'Image Shape' }),
              el('th', { className: 'p-3.5 text-start', text: isAr ? 'إجراء' : 'Action' })
            )
          ),
          el(
            'tbody',
            { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
            renderLayoutRow('categories', 'الأقسام والخدمات', 'Categories & Services', { cols_desktop: 4, cols_mobile: 3, shape: '16:10' }),
            renderLayoutRow('products', 'المنتجات', 'Products', { cols_desktop: 4, cols_mobile: 3, shape: '1:1' })
          )
        )
      )
    ),

    // Site Logo («تغيير اللوغو»)
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
      },
      el('h3', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'تغيير لوغو المتجر' : 'Change Store Logo',
      }),
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-4' },
        logoPreviewSlot,
        el(
          'div',
          { className: 'flex-1 min-w-[220px] flex flex-wrap items-center gap-2' },
          logoUrlIn,
          logoFileIn,
          el('button', {
            type: 'button',
            className:
              'px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap transition-colors',
            text: isAr ? 'رفع صورة' : 'Upload File',
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              logoFileIn.click();
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
            text: isAr ? 'حفظ اللوغو' : 'Save Logo',
            onClick: async () => {
              try {
                let finalLogoUrl = logoUrlIn.value.trim();
                if (!logoDraft.pendingImage && finalLogoUrl && !isSafeImagePreviewUrl(finalLogoUrl)) {
                  showToast(isAr ? 'رابط اللوغو غير صالح' : 'Invalid logo URL', 'error');
                  return;
                }
                if (logoDraft.pendingImage) {
                  finalLogoUrl = await uploadCompressedImageData(logoDraft.pendingImage, { silent: true });
                  if (logoDraft.pendingImage.previewUrl) {
                    URL.revokeObjectURL(logoDraft.pendingImage.previewUrl);
                  }
                  logoDraft.pendingImage = null;
                }
                logoDraft.url = finalLogoUrl;
                logoDraft.syncedSettingsUrl = finalLogoUrl;
                const res = await apiFetch('/api/admin/appearance', {
                  method: 'PATCH',
                  body: { site_logo_url: finalLogoUrl },
                });
                cacheSiteLogoUrl(res.settings?.site_logo_url ?? finalLogoUrl);
                setState({ settings: res.settings });
                showToast(isAr ? 'تم حفظ اللوغو بنجاح' : 'Logo saved', 'success');
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-3.5 py-2 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer whitespace-nowrap transition-colors',
            text: isAr ? 'استعادة الافتراضي' : 'Reset Default',
            onClick: async () => {
              try {
                if (logoDraft.pendingImage?.previewUrl) {
                  URL.revokeObjectURL(logoDraft.pendingImage.previewUrl);
                }
                logoDraft.pendingImage = null;
                logoDraft.url = defaultLogo;
                logoDraft.syncedSettingsUrl = defaultLogo;
                logoDraft.statsAr = '';
                logoDraft.statsEn = '';
                logoUrlIn.value = defaultLogo;
                refreshLogoPreview();
                const res = await apiFetch('/api/admin/appearance', {
                  method: 'PATCH',
                  body: { site_logo_url: defaultLogo },
                });
                cacheSiteLogoUrl(res.settings?.site_logo_url || defaultLogo);
                setState({ settings: res.settings });
                showToast(isAr ? 'تمت استعادة الشعار الافتراضي' : 'Default logo restored', 'success');
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        ),
        logoUploadStats
      )
    )
  );
}

// ==================== 5B. EXTENDED SLIDERS TAB («صور السلايدر») ====================
export function renderSlidersExtendedTab() {
  const isAr = state.lang === 'ar';
  const sliders = state.adminSliders || [];

  const sTitleAr = el('input', {
    type: 'text',
    value: sliderAddDraft.title_ar,
    placeholder: isAr ? 'عنوان الشريحة الإعلانية (اختياري)' : 'Banner Title (optional)',
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      sliderAddDraft.title_ar = e.target.value;
    },
  });
  const sSubtitle = el('input', {
    type: 'text',
    value: sliderAddDraft.subtitle_ar,
    placeholder: isAr ? 'وصف مختصر (اختياري)' : 'Subtitle (optional)',
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      sliderAddDraft.subtitle_ar = e.target.value;
    },
  });
  const sImg = el('input', {
    type: 'text',
    dir: 'ltr',
    value: sliderAddDraft.image_url,
    placeholder: 'Image URL',
    className:
      'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const sUploadStats = el('p', {
    className: `text-[11px] font-mono-num text-emerald-700 dark:text-emerald-400 ${
      sliderAddDraft.statsAr ? '' : 'hidden'
    }`,
    text: isAr ? sliderAddDraft.statsAr : sliderAddDraft.statsEn,
  });
  const sPreviewWrap = el('div', { className: 'hidden pt-1.5' });
  const sFileIn = el('input', {
    type: 'file',
    accept: 'image/*',
    className: 'hidden',
  });

  const refreshAddSlidePreview = () => {
    const previewSrc = sliderAddDraft.pendingImage?.previewUrl || String(sliderAddDraft.image_url || '').trim();
    if (!previewSrc || !isSafeImagePreviewUrl(previewSrc)) {
      sPreviewWrap.className = 'hidden pt-1.5';
      clear(sPreviewWrap);
      return;
    }
    sPreviewWrap.className =
      'mt-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] p-2 flex items-center gap-3';
    sPreviewWrap.replaceChildren(
      el('img', {
        src: previewSrc,
        alt: sliderAddDraft.title_ar || 'Slider Preview',
        loading: 'lazy',
        decoding: 'async',
        className:
          'w-24 aspect-[16/9] rounded-lg object-contain border border-sky-200 dark:border-slate-700 bg-[#0B0F17] shrink-0',
      }),
      el(
        'div',
        { className: 'min-w-0 flex-1 space-y-1' },
        el('p', {
          className: 'text-[11px] font-semibold text-slate-700 dark:text-slate-200 truncate',
          text: sliderAddDraft.pendingImage
            ? isAr
              ? 'معاينة الشريحة (WebP مضغوطة — ستُرفع عند النشر)'
              : 'Compressed WebP Preview (uploads on publish)'
            : isAr
              ? 'معاينة الشريحة'
              : 'Slider Preview',
        }),
        el(
          'div',
          { className: 'flex items-center gap-1.5' },
          el('button', {
            type: 'button',
            className:
              'px-2 py-0.5 rounded-lg bg-white dark:bg-[#111827] border border-sky-200 dark:border-slate-700 text-[11px] font-semibold text-[#0284C7] dark:text-[#38BDF8] cursor-pointer hover:bg-sky-50 dark:hover:bg-slate-800',
            text: isAr ? 'تغيير' : 'Change',
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              sFileIn.click();
            },
          }),
          el('button', {
            type: 'button',
            className:
              'px-2 py-0.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[11px] font-semibold text-rose-700 dark:text-rose-300 cursor-pointer',
            text: isAr ? 'إزالة' : 'Remove',
            onClick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (sliderAddDraft.pendingImage?.previewUrl) {
                URL.revokeObjectURL(sliderAddDraft.pendingImage.previewUrl);
              }
              sliderAddDraft.pendingImage = null;
              sliderAddDraft.image_url = '';
              sliderAddDraft.statsAr = '';
              sliderAddDraft.statsEn = '';
              sImg.value = '';
              sFileIn.value = '';
              sUploadStats.textContent = '';
              sUploadStats.classList.add('hidden');
              refreshAddSlidePreview();
            },
          })
        )
      )
    );
  };

  sImg.addEventListener('input', (e) => {
    sliderAddDraft.image_url = e.target.value;
    if (sliderAddDraft.pendingImage?.previewUrl) {
      URL.revokeObjectURL(sliderAddDraft.pendingImage.previewUrl);
    }
    sliderAddDraft.pendingImage = null;
    refreshAddSlidePreview();
  });

  sFileIn.addEventListener('change', async (e) => {
    e.stopPropagation();
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const compressed = await compressImageToWebp(f, { mode: 'slider' });
      if (sliderAddDraft.pendingImage?.previewUrl) {
        URL.revokeObjectURL(sliderAddDraft.pendingImage.previewUrl);
      }
      sliderAddDraft.pendingImage = compressed;
      sliderAddDraft.statsAr = compressed.summaryAr;
      sliderAddDraft.statsEn = compressed.summaryEn;
      sUploadStats.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
      sUploadStats.classList.remove('hidden');
      refreshAddSlidePreview();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      sFileIn.value = '';
    }
  });

  refreshAddSlidePreview();

  const sLink = el('input', {
    type: 'text',
    dir: 'ltr',
    value: sliderAddDraft.link_url,
    placeholder: isAr ? 'رابط التوجيه (اختياري): #category:games أو https://...' : 'Link URL (optional): #category:games or https://...',
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    onInput: (e) => {
      sliderAddDraft.link_url = e.target.value;
    },
  });

  const posOptions = [
    { value: 'center', labelAr: 'تموضع الصورة: وسط (Center)', labelEn: 'Position: Center' },
    { value: 'top', labelAr: 'تموضع الصورة: أعلى (Top)', labelEn: 'Position: Top' },
    { value: 'bottom', labelAr: 'تموضع الصورة: أسفل (Bottom)', labelEn: 'Position: Bottom' },
    { value: '50% 25%', labelAr: 'تموضع الصورة: أعلى الوسط (25%)', labelEn: 'Position: Upper Center (25%)' },
    { value: '50% 75%', labelAr: 'تموضع الصورة: أسفل الوسط (75%)', labelEn: 'Position: Lower Center (75%)' },
  ];

  const sPosSel = el(
    'select',
    {
      className:
        'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      onChange: (e) => {
        sliderAddDraft.image_position = e.target.value;
      },
    },
    ...posOptions.map((o) =>
      el('option', {
        value: o.value,
        text: isAr ? o.labelAr : o.labelEn,
        selected: (sliderAddDraft.image_position || 'center') === o.value,
      })
    )
  );

  const publishBtn = el('button', {
    type: 'submit',
    className: 'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors',
    text: isAr ? 'نشر في السلايدر' : 'Publish Slide',
  });

  return el(
    'div',
    { className: 'space-y-5' },
    // Add Slide card
    el(
      'form',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          const typedUrl = sImg.value.trim();
          if (!sliderAddDraft.pendingImage && (!typedUrl || !isSafeImagePreviewUrl(typedUrl))) {
            showToast(isAr ? 'يرجى اختيار صورة صالحة للسلايدر أولاً' : 'Please select a valid slider image first', 'error');
            return;
          }
          publishBtn.disabled = true;
          try {
            let finalUrl = typedUrl;
            if (sliderAddDraft.pendingImage) {
              publishBtn.textContent = isAr ? 'جاري رفع الصورة...' : 'Uploading...';
              finalUrl = await uploadCompressedImageData(sliderAddDraft.pendingImage, { silent: true });
              if (sliderAddDraft.pendingImage.previewUrl) {
                URL.revokeObjectURL(sliderAddDraft.pendingImage.previewUrl);
              }
              sliderAddDraft.pendingImage = null;
            }
            await apiFetch('/api/admin/sliders', {
              method: 'POST',
              body: {
                title_ar: sTitleAr.value.trim(),
                subtitle_ar: sSubtitle.value.trim(),
                image_url: finalUrl,
                image_position: sPosSel.value || 'center',
                link_url: sLink.value.trim(),
                sort_order: sliders.length + 1,
              },
            });
            sliderAddDraft.title_ar = '';
            sliderAddDraft.subtitle_ar = '';
            sliderAddDraft.image_url = '';
            sliderAddDraft.image_position = 'center';
            sliderAddDraft.link_url = '';
            sliderAddDraft.statsAr = '';
            sliderAddDraft.statsEn = '';
            showToast(isAr ? 'تمت إضافة الشريحة' : 'Slider added', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            publishBtn.disabled = false;
            publishBtn.textContent = isAr ? 'نشر في السلايدر' : 'Publish Slide';
          }
        },
      },
      el('h3', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'إضافة صورة للسلايدر' : 'Add Slider Image',
      }),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-start' },
        sTitleAr,
        sSubtitle,
        el(
          'div',
          { className: 'space-y-1' },
          el(
            'div',
            { className: 'flex items-center gap-2' },
            sImg,
            sFileIn,
            el('button', {
              type: 'button',
              className:
                'px-3 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap transition-colors',
              text: isAr ? 'رفع صورة' : 'Upload',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                sFileIn.click();
              },
            })
          ),
          sUploadStats,
          sPreviewWrap
        ),
        el('div', { className: 'grid grid-cols-1 gap-2' }, sLink, sPosSel)
      ),
      publishBtn
    ),

    // Existing sliders with inline edit + deferred WebP file upload + toggle active
    el(
      'div',
      { className: 'grid grid-cols-1 md:grid-cols-2 gap-4' },
      ...sliders.map((s) => {
        let pendingRowImage = null;
        const rowPreviewImg = el('img', {
          src: s.image_url,
          alt: s.title_ar,
          loading: 'lazy',
          decoding: 'async',
          style: { objectPosition: s.image_position || 'center' },
          className: 'w-full aspect-[16/9] object-cover bg-[#0B0F17]',
        });
        const titleIn = el('input', {
          type: 'text',
          value: s.title_ar || '',
          placeholder: isAr ? 'العنوان' : 'Title',
          className:
            'w-full rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
        });
        const imgIn = el('input', {
          type: 'text',
          dir: 'ltr',
          value: s.image_url || '',
          className:
            'flex-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
          onInput: (e) => {
            if (pendingRowImage?.previewUrl) {
              URL.revokeObjectURL(pendingRowImage.previewUrl);
            }
            pendingRowImage = null;
            if (isSafeImagePreviewUrl(e.target.value.trim())) {
              rowPreviewImg.src = e.target.value.trim();
            }
          },
        });
        const rowStats = el('p', {
          className: 'hidden text-[11px] font-mono-num text-emerald-700 dark:text-emerald-400',
        });
        const rowFile = el('input', {
          type: 'file',
          accept: 'image/*',
          className: 'hidden',
          onChange: async (e) => {
            e.stopPropagation();
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              const compressed = await compressImageToWebp(f, { mode: 'slider' });
              if (pendingRowImage?.previewUrl) {
                URL.revokeObjectURL(pendingRowImage.previewUrl);
              }
              pendingRowImage = compressed;
              rowPreviewImg.src = compressed.previewUrl;
              rowStats.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
              rowStats.classList.remove('hidden');
            } catch (err) {
              showToast(err.message, 'error');
            } finally {
              rowFile.value = '';
            }
          },
        });
        const linkIn = el('input', {
          type: 'text',
          dir: 'ltr',
          value: s.link_url || '',
          className:
            'flex-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
        });
        const rowPosSel = el(
          'select',
          {
            className:
              'rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
            onChange: (e) => {
              rowPreviewImg.style.objectPosition = e.target.value || 'center';
            },
          },
          ...posOptions.map((o) =>
            el('option', {
              value: o.value,
              text: isAr ? o.labelAr : o.labelEn,
              selected: (s.image_position || 'center') === o.value,
            })
          )
        );
        const orderIn = el('input', {
          type: 'number',
          value: s.sort_order ?? 1,
          className:
            'w-20 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
        });

        return el(
          'div',
          {
            className:
              'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm overflow-hidden',
          },
          rowPreviewImg,
          el(
            'div',
            { className: 'p-4 space-y-2.5' },
            titleIn,
            el(
              'div',
              { className: 'flex items-center gap-2' },
              imgIn,
              rowFile,
              el('button', {
                type: 'button',
                className:
                  'px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                text: isAr ? 'استبدال' : 'Upload',
                onClick: (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  rowFile.click();
                },
              })
            ),
            rowStats,
            el('div', { className: 'flex flex-wrap items-center gap-2' }, linkIn, orderIn),
            rowPosSel,
            el(
              'div',
              { className: 'flex flex-wrap items-center justify-between gap-2 pt-1' },
              el('button', {
                type: 'button',
                className: `px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                  s.is_active
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                    : 'bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`,
                text: s.is_active ? (isAr ? 'مفعّل' : 'Active') : isAr ? 'مخفي' : 'Hidden',
                onClick: async () => {
                  await apiFetch(`/api/admin/sliders/${s.id}`, {
                    method: 'PATCH',
                    body: { is_active: !s.is_active },
                  });
                  await loadAdminData();
                },
              }),
              el(
                'div',
                { className: 'flex items-center gap-2' },
                el('button', {
                  type: 'button',
                  className:
                    'px-3 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors',
                  text: isAr ? 'حفظ' : 'Save',
                  onClick: async () => {
                    try {
                      let finalRowUrl = imgIn.value.trim();
                      if (!pendingRowImage && (!finalRowUrl || !isSafeImagePreviewUrl(finalRowUrl))) {
                        showToast(isAr ? 'يرجى إدخال رابط صورة صالح' : 'Please provide a valid image URL', 'error');
                        return;
                      }
                      if (pendingRowImage) {
                        finalRowUrl = await uploadCompressedImageData(pendingRowImage, { silent: true });
                        if (pendingRowImage.previewUrl) {
                          URL.revokeObjectURL(pendingRowImage.previewUrl);
                        }
                        pendingRowImage = null;
                      }
                      await apiFetch(`/api/admin/sliders/${s.id}`, {
                        method: 'PATCH',
                        body: {
                          title_ar: titleIn.value.trim(),
                          image_url: finalRowUrl,
                          image_position: rowPosSel.value || 'center',
                          link_url: linkIn.value.trim(),
                          sort_order: Number(orderIn.value || 1),
                        },
                      });
                      showToast(isAr ? 'تم تحديث الشريحة' : 'Slider updated', 'success');
                      await loadAdminData();
                    } catch (err) {
                      showToast(err.message, 'error');
                    }
                  },
                }),
                el('button', {
                  type: 'button',
                  className:
                    'px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer transition-colors',
                  text: isAr ? 'حذف' : 'Delete',
                  onClick: async () => {
                    if (pendingRowImage?.previewUrl) {
                      URL.revokeObjectURL(pendingRowImage.previewUrl);
                    }
                    await apiFetch(`/api/admin/sliders/${s.id}`, { method: 'DELETE' });
                    showToast(isAr ? 'تم حذف الشريحة' : 'Slider deleted', 'success');
                    await loadAdminData();
                  },
                })
              )
            )
          )
        );
      })
    )
  );
}

// ==================== 5C. NEWS TICKER TAB («شريط الأخبار») ====================
export function renderNewsTickerTab() {
  const isAr = state.lang === 'ar';
  const items = state.adminNewsTicker || [];

  const textArIn = el('input', {
    type: 'text',
    required: true,
    placeholder: isAr ? 'نص الإعلان بالعربية' : 'Announcement Text (AR)',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const textEnIn = el('input', {
    type: 'text',
    placeholder: isAr ? 'النص بالإنجليزية (اختياري)' : 'Announcement Text (EN)',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const linkIn = el('input', {
    type: 'text',
    dir: 'ltr',
    placeholder: '#category:games or https://...',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const orderIn = el('input', {
    type: 'number',
    value: items.length + 1,
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'form',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            await apiFetch('/api/admin/news-ticker', {
              method: 'POST',
              body: {
                text_ar: textArIn.value.trim(),
                text_en: textEnIn.value.trim() || textArIn.value.trim(),
                link_url: linkIn.value.trim(),
                sort_order: Number(orderIn.value || 1),
              },
            });
            showToast(isAr ? 'تمت إضافة الإعلان لشريط الأخبار' : 'Ticker item added', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el('h3', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'إضافة خبر / إعلان في الشريط المتحرك' : 'Add News Ticker Item',
      }),
      el('div', { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3' }, textArIn, textEnIn, linkIn, orderIn),
      el('button', {
        type: 'submit',
        className: 'px-5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors',
        text: isAr ? 'إضافة للشريط' : 'Add Ticker Item',
      })
    ),

    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm divide-y divide-sky-100 dark:divide-slate-800',
      },
      items.length === 0
        ? el('p', {
            className: 'p-6 text-center text-xs text-slate-500 dark:text-slate-400',
            text: isAr ? 'لا توجد إعلانات في شريط الأخبار.' : 'No news ticker items yet.',
          })
        : null,
      ...items.map((item) => {
        const tAr = el('input', {
          type: 'text',
          value: item.text_ar || '',
          className:
            'flex-1 min-w-[200px] rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white',
        });
        const lUrl = el('input', {
          type: 'text',
          dir: 'ltr',
          value: item.link_url || '',
          placeholder: '#recharge',
          className:
            'w-40 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
        });
        return el(
          'div',
          { className: 'p-4 flex flex-wrap items-center justify-between gap-2.5' },
          tAr,
          lUrl,
          el(
            'div',
            { className: 'flex items-center gap-2' },
            el('button', {
              type: 'button',
              className: `px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                item.is_active
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                  : 'bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`,
              text: item.is_active ? (isAr ? 'نشط' : 'Active') : isAr ? 'متوقف' : 'Inactive',
              onClick: async () => {
                await apiFetch(`/api/admin/news-ticker/${item.id}`, {
                  method: 'PATCH',
                  body: { is_active: !item.is_active },
                });
                await loadAdminData();
              },
            }),
            el('button', {
              type: 'button',
              className:
                'px-3 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors',
              text: isAr ? 'حفظ' : 'Save',
              onClick: async () => {
                try {
                  await apiFetch(`/api/admin/news-ticker/${item.id}`, {
                    method: 'PATCH',
                    body: { text_ar: tAr.value.trim(), link_url: lUrl.value.trim() },
                  });
                  showToast(isAr ? 'تم التحديث' : 'Updated', 'success');
                  await loadAdminData();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            }),
            el('button', {
              type: 'button',
              className:
                'px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer transition-colors',
              text: isAr ? 'حذف' : 'Delete',
              onClick: async () => {
                await apiFetch(`/api/admin/news-ticker/${item.id}`, { method: 'DELETE' });
                showToast(isAr ? 'تم الحذف' : 'Deleted', 'success');
                await loadAdminData();
              },
            })
          )
        );
      })
    )
  );
}

// ==================== 5D. WELCOME MESSAGE POPUP TAB («رسالة الترحيب») ====================
export function renderWelcomeTab() {
  const isAr = state.lang === 'ar';
  const wc = state.settings?.welcome_config_json || {
    enabled: false,
    auto_close_sec: 0,
    content_html: '',
  };

  const enabledChk = el('input', {
    type: 'checkbox',
    checked: Boolean(wc.enabled),
  });

  const autoCloseIn = el('input', {
    type: 'number',
    min: 0,
    max: 120,
    value: Number(wc.auto_close_sec || 0),
    className:
      'w-32 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const richEditor = el('div', {
    contentEditable: 'true',
    className:
      'min-h-[150px] rounded-b-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] p-4 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0284C7]',
  });
  renderSafeRichText(richEditor, wc.content_html || '');

  const execCmd = (cmd, val = null) => {
    richEditor.focus();
    document.execCommand(cmd, false, val);
  };
  const tbBtn = (label, onClick, extraCls = '') =>
    el('button', {
      type: 'button',
      className: `px-2.5 py-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-[#0284C7] hover:text-white cursor-pointer transition-colors ${extraCls}`,
      text: label,
      onClick,
    });

  return el(
    'div',
    {
      className:
        'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-6 space-y-5',
    },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3' },
      el('h2', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'إعداد رسالة الترحيب المنبثقة للزوار' : 'Welcome Popup Message Setup',
      }),
      el(
        'label',
        { className: 'inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer' },
        enabledChk,
        el('span', { text: isAr ? 'تفعيل عرض رسالة الترحيب عند الدخول' : 'Enable Welcome Popup on Entry' })
      )
    ),

    el(
      'div',
      { className: 'space-y-1' },
      el('label', {
        className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
        text: isAr ? 'الإغلاق التلقائي بالثواني (0 = إغلاق يدوي فقط)' : 'Auto-close seconds (0 = manual close)',
      }),
      autoCloseIn
    ),

    el(
      'div',
      { className: 'space-y-1' },
      el('label', {
        className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
        text: isAr ? 'محتوى رسالة الترحيب (نص منسق)' : 'Welcome Message Content (Rich Text)',
      }),
      el(
        'div',
        {
          className:
            'flex flex-wrap items-center gap-1.5 rounded-t-xl border border-b-0 border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] p-2',
        },
        tbBtn('B', () => execCmd('bold'), 'font-bold'),
        tbBtn('I', () => execCmd('italic'), 'italic'),
        tbBtn('U', () => execCmd('underline'), 'underline'),
        tbBtn(isAr ? 'أزرق' : 'Blue', () => execCmd('foreColor', '#0284C7'), 'text-[#0284C7] dark:text-[#38BDF8]'),
        tbBtn(isAr ? 'أخضر' : 'Green', () => execCmd('foreColor', '#059669'), 'text-emerald-700 dark:text-emerald-300'),
        tbBtn(isAr ? 'أحمر' : 'Red', () => execCmd('foreColor', '#E11D48'), 'text-rose-600 dark:text-rose-300'),
        tbBtn(isAr ? 'يمين' : 'Right', () => execCmd('justifyRight')),
        tbBtn(isAr ? 'وسط' : 'Center', () => execCmd('justifyCenter')),
        tbBtn(isAr ? 'يسار' : 'Left', () => execCmd('justifyLeft'))
      ),
      richEditor
    ),

    el(
      'div',
      { className: 'flex flex-wrap items-center gap-3' },
      el('button', {
        type: 'button',
        className:
          'px-5 py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer transition-colors',
        text: isAr ? 'حفظ رسالة الترحيب' : 'Save Welcome Message',
        onClick: async () => {
          try {
            const cleanHtml = sanitizeRichHtmlString(richEditor.innerHTML);
            const res = await apiFetch('/api/admin/appearance', {
              method: 'PATCH',
              body: {
                welcome_config: {
                  enabled: enabledChk.checked,
                  auto_close_sec: Number(autoCloseIn.value || 0),
                  content_html: cleanHtml,
                },
              },
            });
            setState({ settings: res.settings });
            showToast(isAr ? 'تم حفظ إعدادات رسالة الترحيب' : 'Welcome message saved', 'success');
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      }),
      el('button', {
        type: 'button',
        className:
          'px-4 py-2.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer transition-colors',
        text: isAr ? 'معاينة الرسالة' : 'Preview Popup',
        onClick: () => {
          const cleanHtml = sanitizeRichHtmlString(richEditor.innerHTML);
          setState({
            settings: {
              ...state.settings,
              welcome_config_json: {
                enabled: enabledChk.checked,
                auto_close_sec: Number(autoCloseIn.value || 0),
                content_html: cleanHtml,
              },
            },
            modal: { type: 'welcome-popup' },
          });
        },
      })
    )
  );
}
