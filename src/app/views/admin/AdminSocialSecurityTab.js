import { clear, el, isSafeHref } from '../../dom.js';
import { svgIcon } from '../../icons.js';
import { apiFetch, loadAdminData, setState, showToast, state } from '../../state.js';

const twoFaDraft = {
  secret: '',
  qrSvg: '',
};

let socialEditingId = null;

const msgDraft = {
  previewTab: 'success', // 'success' | 'processing' | 'failed'
};

// ==================== 1. SOCIAL MEDIA LINKS TAB («إدارة وسائل التواصل») ====================
export function renderSocialTab() {
  const isAr = state.lang === 'ar';
  const links = [...(state.adminSocialLinks || [])].sort(
    (a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || a.id - b.id
  );
  const floatingEnabled = Boolean(state.floatingSocialEnabled);

  const iconBadgeColor = (key) => {
    const colors = {
      whatsapp: 'bg-emerald-600 text-white',
      telegram: 'bg-sky-500 text-white',
      facebook: 'bg-blue-600 text-white',
      instagram: 'bg-pink-600 text-white',
      tiktok: 'bg-slate-900 text-white',
      youtube: 'bg-rose-600 text-white',
    };
    return colors[key] || 'bg-slate-700 text-white';
  };

  const iconSvgMap = {
    whatsapp: 'message',
    telegram: 'send',
    facebook: 'share',
    instagram: 'globe',
    tiktok: 'share',
    youtube: 'globe',
    message: 'message',
    globe: 'globe',
    share: 'share',
  };

  const editingItem = links.find((l) => l.id === socialEditingId) || null;

  const renderEditCard = (item) => {
    const nameArIn = el('input', {
      type: 'text',
      value: item.name_ar || '',
      placeholder: isAr ? 'الاسم بالعربية' : 'Name (AR)',
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    });
    const nameEnIn = el('input', {
      type: 'text',
      value: item.name_en || '',
      placeholder: isAr ? 'الاسم بالإنجليزية' : 'Name (EN)',
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    });
    const urlIn = el('input', {
      type: 'url',
      dir: 'ltr',
      value: item.link_url || '',
      placeholder: 'https://...',
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    });
    const iconSel = el(
      'select',
      {
        className:
          'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs text-slate-900 dark:text-white',
      },
      ...['whatsapp', 'telegram', 'facebook', 'instagram', 'tiktok', 'youtube', 'message', 'globe', 'share'].map(
        (k) => el('option', { value: k, text: k, selected: item.icon_key === k })
      )
    );
    const activeChk = el('input', {
      type: 'checkbox',
      checked: Boolean(item.is_active),
    });

    return el(
      'form',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            await apiFetch(`/api/admin/social-links/${item.id}`, {
              method: 'PATCH',
              body: {
                name_ar: nameArIn.value.trim(),
                name_en: nameEnIn.value.trim() || nameArIn.value.trim(),
                link_url: urlIn.value.trim(),
                icon_key: iconSel.value,
                is_active: activeChk.checked,
              },
            });
            socialEditingId = null;
            showToast(isAr ? 'تم تحديث قناة التواصل' : 'Social channel updated', 'success');
            await loadAdminData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el(
        'div',
        { className: 'flex items-center justify-between' },
        el('h3', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? `تعديل قناة: ${item.name_ar}` : `Edit Channel: ${item.name_en}`,
        }),
        el('button', {
          type: 'button',
          className: 'text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline cursor-pointer',
          text: isAr ? 'إلغاء' : 'Cancel',
          onClick: () => {
            socialEditingId = null;
            setState({});
          },
        })
      ),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3' },
        nameArIn,
        nameEnIn,
        urlIn,
        iconSel
      ),
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-3 pt-1' },
        el(
          'label',
          { className: 'inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer' },
          activeChk,
          el('span', { text: isAr ? 'تفعيل القناة في المتجر' : 'Channel Active' })
        ),
        el('button', {
          type: 'submit',
          className:
            'px-5 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'حفظ التعديل' : 'Save Changes',
        })
      )
    );
  };

  const moveChannel = async (index, delta) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= links.length) return;
    const reordered = [...links];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);
    try {
      const res = await apiFetch('/api/admin/social-links/reorder', {
        method: 'PATCH',
        body: { ordered_ids: reordered.map((l) => l.id) },
      });
      setState({
        adminSocialLinks: res.social_links || reordered,
        socialLinks: (res.social_links || reordered).filter((l) => l.is_active),
      });
      showToast(isAr ? 'تم تحديث الترتيب' : 'Order updated', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  return el(
    'div',
    { className: 'space-y-5' },
    // Floating toggle card
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4',
      },
      el(
        'div',
        { className: 'space-y-1' },
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? 'عرض زر التواصل العائم في الموقع' : 'Show Floating Social Button on Site',
        }),
        el('p', {
          className: 'text-xs text-slate-600 dark:text-slate-300',
          text: isAr
            ? 'عند التفعيل يظهر زر عائم للعملاء يضم جميع قنوات التواصل المفعّلة.'
            : 'Shows a floating contact launcher across the customer storefront.',
        })
      ),
      el(
        'button',
        {
          type: 'button',
          className: `px-4 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
            floatingEnabled
              ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
              : 'border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800'
          }`,
          text: floatingEnabled
            ? isAr
              ? 'مفعّل ✓ (انقر للإيقاف)'
              : 'Enabled ✓ (Click to Disable)'
            : isAr
              ? 'معطّل (انقر للتفعيل)'
              : 'Disabled (Click to Enable)',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/admin/social-links/toggle-floating', {
                method: 'PATCH',
                body: { floating_social_enabled: !floatingEnabled },
              });
              setState({
                floatingSocialEnabled: Boolean(res.floating_social_enabled),
                settings: res.settings || state.settings,
              });
              showToast(isAr ? 'تم تحديث حالة الزر العائم' : 'Floating button updated', 'success');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        }
      )
    ),

    editingItem ? renderEditCard(editingItem) : null,

    // Channels table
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
            el('th', { className: 'p-3.5 text-start', text: isAr ? 'الترتيب' : 'Order' }),
            el('th', { className: 'p-3.5 text-start', text: isAr ? 'الأيقونة' : 'Icon' }),
            el('th', { className: 'p-3.5 text-start', text: isAr ? 'القناة' : 'Channel' }),
            el('th', { className: 'p-3.5 text-start', text: isAr ? 'الرابط' : 'URL' }),
            el('th', { className: 'p-3.5 text-start', text: isAr ? 'التفعيل' : 'Active' }),
            el('th', { className: 'p-3.5 text-start', text: isAr ? 'إجراءات' : 'Actions' })
          )
        ),
        el(
          'tbody',
          { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
          ...links.map((item, idx) =>
            el(
              'tr',
              { className: 'hover:bg-sky-50/70 dark:hover:bg-slate-800/50' },
              el(
                'td',
                { className: 'p-3.5 whitespace-nowrap' },
                el(
                  'div',
                  { className: 'inline-flex items-center gap-1.5' },
                  el('span', {
                    className: 'font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] min-w-[26px]',
                    text: `#${idx + 1}`,
                  }),
                  el('button', {
                    type: 'button',
                    disabled: idx === 0,
                    className:
                      'w-6 h-6 rounded-md border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 disabled:opacity-35 cursor-pointer font-bold',
                    text: '▲',
                    onClick: () => moveChannel(idx, -1),
                  }),
                  el('button', {
                    type: 'button',
                    disabled: idx === links.length - 1,
                    className:
                      'w-6 h-6 rounded-md border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 disabled:opacity-35 cursor-pointer font-bold',
                    text: '▼',
                    onClick: () => moveChannel(idx, 1),
                  })
                )
              ),
              el(
                'td',
                { className: 'p-3.5' },
                el(
                  'span',
                  {
                    className: `w-8 h-8 rounded-lg inline-flex items-center justify-center ${iconBadgeColor(item.icon_key)}`,
                  },
                  svgIcon(iconSvgMap[item.icon_key] || 'message', 'w-4 h-4')
                )
              ),
              el('td', {
                className: 'p-3.5 font-bold text-slate-900 dark:text-white whitespace-nowrap',
                text: isAr ? item.name_ar : item.name_en || item.name_ar,
              }),
              el('td', {
                className: 'p-3.5 max-w-[240px] truncate font-mono-num text-slate-600 dark:text-slate-300',
                dir: 'ltr',
                text: item.link_url || '-',
              }),
              el(
                'td',
                { className: 'p-3.5' },
                el('button', {
                  type: 'button',
                  className: `px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer whitespace-nowrap ${
                    item.is_active
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`,
                  text: item.is_active ? (isAr ? 'مفعّل' : 'Active') : isAr ? 'معطّل' : 'Inactive',
                  onClick: async () => {
                    try {
                      await apiFetch(`/api/admin/social-links/${item.id}`, {
                        method: 'PATCH',
                        body: { is_active: !item.is_active },
                      });
                      await loadAdminData();
                    } catch (err) {
                      showToast(err.message, 'error');
                    }
                  },
                })
              ),
              el(
                'td',
                { className: 'p-3.5' },
                el('button', {
                  type: 'button',
                  className:
                    'px-3 py-1.5 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-[#0284C7] hover:text-white font-semibold cursor-pointer whitespace-nowrap transition-colors',
                  text: isAr ? 'تعديل' : 'Edit',
                  onClick: () => {
                    socialEditingId = item.id;
                    setState({});
                  },
                })
              )
            )
          )
        )
      )
    )
  );
}

// ==================== 2. TWO-FACTOR AUTHENTICATION TAB («التحقق بخطوتين») ====================
export function renderTwoFactorTab() {
  const isAr = state.lang === 'ar';
  const user = state.user || {};
  const totpEnabled = Boolean(user.totp_enabled);
  const pinEnabled = Boolean(user.pin_enabled);

  const totpCodeIn = el('input', {
    type: 'text',
    dir: 'ltr',
    maxLength: 6,
    inputMode: 'numeric',
    placeholder: '000000',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num tracking-widest text-center text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const pinIn = el('input', {
    type: 'password',
    dir: 'ltr',
    maxLength: 4,
    inputMode: 'numeric',
    placeholder: '••••',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num tracking-widest text-center text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });
  const confirmPinIn = el('input', {
    type: 'password',
    dir: 'ltr',
    maxLength: 4,
    inputMode: 'numeric',
    placeholder: '••••',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num tracking-widest text-center text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const qrPreviewContainer = el('div', {
    className: 'w-44 h-44 rounded-xl border border-sky-200 dark:border-slate-700 bg-white p-2 flex items-center justify-center',
  });
  if (twoFaDraft.qrSvg) {
    try {
      const parsed = new DOMParser().parseFromString(twoFaDraft.qrSvg, 'image/svg+xml');
      const svgNode = parsed.documentElement;
      if (svgNode && svgNode.tagName.toLowerCase() === 'svg') {
        qrPreviewContainer.appendChild(document.importNode(svgNode, true));
      }
    } catch {
      // ignore invalid svg
    }
  }

  return el(
    'div',
    { className: 'space-y-5' },
    // Current 2FA Status Summary
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 flex flex-wrap items-center justify-between gap-4',
      },
      el(
        'div',
        { className: 'space-y-1' },
        el('h2', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? 'الحالة الحالية للتحقق بخطوتين (2FA)' : 'Current Two-Factor Authentication Status',
        }),
        el('p', {
          className: 'text-xs text-slate-600 dark:text-slate-300',
          text: isAr
            ? 'عند تفعيل أي طريقة سيتم طلب التحقق الإضافي مباشرة بعد إدخال كلمة المرور عند تسجيل الدخول.'
            : 'Enabled methods require verification right after password login.',
        })
      ),
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        el('span', {
          className: `px-3 py-1.5 rounded-xl text-xs font-bold ${
            totpEnabled
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              : 'bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
          }`,
          text: `Google Authenticator: ${totpEnabled ? (isAr ? 'مفعّل' : 'Enabled') : isAr ? 'غير مفعّل' : 'Disabled'}`,
        }),
        el('span', {
          className: `px-3 py-1.5 rounded-xl text-xs font-bold ${
            pinEnabled
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              : 'bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
          }`,
          text: `PIN (4 Digits): ${pinEnabled ? (isAr ? 'مفعّل' : 'Enabled') : isAr ? 'غير مفعّل' : 'Disabled'}`,
        })
      )
    ),

    el(
      'div',
      { className: 'grid grid-cols-1 lg:grid-cols-2 gap-5' },
      // Section 1: Google Authenticator TOTP
      el(
        'div',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
        },
        el(
          'div',
          { className: 'flex items-center justify-between gap-2' },
          el('h3', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: isAr ? 'التفعيل عبر Google Authenticator (TOTP)' : 'Google Authenticator (TOTP)',
          }),
          totpEnabled
            ? el('button', {
                type: 'button',
                className:
                  'px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer',
                text: isAr ? 'تعطيل TOTP' : 'Disable TOTP',
                onClick: async () => {
                  try {
                    const res = await apiFetch('/api/auth/2fa/totp/disable', { method: 'POST' });
                    twoFaDraft.secret = '';
                    twoFaDraft.qrSvg = '';
                    setState({ user: res.user });
                    showToast(isAr ? 'تم تعطيل Google Authenticator' : 'TOTP disabled', 'success');
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            : null
        ),

        el('button', {
          type: 'button',
          className:
            'px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] hover:bg-[#0284C7] hover:text-white text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors',
          text: isAr ? 'توليد Secret ورمز QR' : 'Generate Secret & QR Code',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/auth/2fa/totp/setup', { method: 'POST' });
              twoFaDraft.secret = res.secret || '';
              twoFaDraft.qrSvg = res.qr_svg || '';
              setState({});
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        }),

        twoFaDraft.secret
          ? el(
              'div',
              { className: 'space-y-3 pt-2 border-t border-sky-100 dark:border-slate-800' },
              el('div', { className: 'flex flex-col sm:flex-row items-center gap-4' },
                qrPreviewContainer,
                el(
                  'div',
                  { className: 'space-y-2 flex-1 w-full' },
                  el('label', {
                    className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300',
                    text: isAr ? 'المفتاح السري (Secret)' : 'Secret Key',
                  }),
                  el('div', {
                    dir: 'ltr',
                    className:
                      'rounded-xl bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 px-3 py-2 text-xs font-mono-num font-bold text-slate-900 dark:text-white break-all',
                    text: twoFaDraft.secret,
                  }),
                  el('label', {
                    className: 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 pt-1',
                    text: isAr ? 'أدخل كود التفعيل (6 أرقام)' : 'Enter 6-digit Activation Code',
                  }),
                  totpCodeIn,
                  el('button', {
                    type: 'button',
                    className:
                      'w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer',
                    text: isAr ? 'تفعيل Google Authenticator' : 'Activate TOTP',
                    onClick: async () => {
                      try {
                        const res = await apiFetch('/api/auth/2fa/totp/enable', {
                          method: 'POST',
                          body: { code: totpCodeIn.value.trim() },
                        });
                        twoFaDraft.secret = '';
                        twoFaDraft.qrSvg = '';
                        setState({ user: res.user });
                        showToast(isAr ? 'تم تفعيل Google Authenticator بنجاح' : 'TOTP activated', 'success');
                      } catch (err) {
                        showToast(err.message, 'error');
                      }
                    },
                  })
                )
              )
            )
          : null
      ),

      // Section 2: 4-Digit PIN
      el(
        'form',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
          onSubmit: async (e) => {
            e.preventDefault();
            try {
              const res = await apiFetch('/api/auth/2fa/pin/enable', {
                method: 'POST',
                body: { pin: pinIn.value.trim(), confirm_pin: confirmPinIn.value.trim() },
              });
              setState({ user: res.user });
              showToast(isAr ? 'تم تفعيل رمز PIN بنجاح' : 'PIN activated', 'success');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        },
        el(
          'div',
          { className: 'flex items-center justify-between gap-2' },
          el('h3', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: isAr ? 'التفعيل برمز PIN (4 أرقام)' : '4-Digit Security PIN',
          }),
          pinEnabled
            ? el('button', {
                type: 'button',
                className:
                  'px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer',
                text: isAr ? 'تعطيل PIN' : 'Disable PIN',
                onClick: async () => {
                  try {
                    const res = await apiFetch('/api/auth/2fa/pin/disable', { method: 'POST', body: {} });
                    setState({ user: res.user });
                    showToast(isAr ? 'تم تعطيل رمز PIN' : 'PIN disabled', 'success');
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            : null
        ),
        el('div', { className: 'space-y-1.5' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
            text: isAr ? 'إدخال PIN (4 أرقام)' : 'Enter 4-digit PIN',
          }),
          pinIn
        ),
        el('div', { className: 'space-y-1.5' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
            text: isAr ? 'تأكيد PIN' : 'Confirm PIN',
          }),
          confirmPinIn
        ),
        el('button', {
          type: 'submit',
          className:
            'w-full py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'تفعيل رمز PIN' : 'Activate PIN',
        })
      )
    )
  );
}

// ==================== 3. ORDER MODAL TITLES & DEFAULT REPLIES («رسائل الطلب والردود») ====================
export function renderOrderMessagesTab() {
  const isAr = state.lang === 'ar';
  const cur = state.settings?.order_messages_json || {};

  const successIn = el('input', {
    type: 'text',
    value: cur.order_title_success || 'تم تنفيذ الطلب بنجاح ✅',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
  });
  const procIn = el('input', {
    type: 'text',
    value: cur.order_title_processing || 'طلبك قيد التنفيذ ⏳',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
  });
  const failIn = el('input', {
    type: 'text',
    value: cur.order_title_failed || 'عذراً، تعذر تنفيذ الطلب ❌',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-900 dark:text-white',
  });
  const acceptReplyIn = el('textarea', {
    rows: 2,
    value: cur.default_accept_reply || 'تم قبول وتنفيذ طلبك بنجاح، شكراً لتعاملك مع JOZEF CARD.',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white',
  });
  const rejectReplyIn = el('textarea', {
    rows: 2,
    value: cur.default_reject_reply || 'تم رفض الطلب وإرجاع كامل المبلغ إلى محفظتك تلقائياً.',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white',
  });

  // Live preview nodes updated immediately on input
  const previewTitleEl = el('h4', { className: 'text-sm font-bold text-slate-900 dark:text-white' });
  const previewStatusBannerEl = el('div', { className: 'rounded-xl p-3 text-xs font-semibold' });
  const previewAcceptEl = el('p', {
    className: 'text-xs text-emerald-700 dark:text-emerald-300 leading-relaxed',
    text: acceptReplyIn.value,
  });
  const previewRejectEl = el('p', {
    className: 'text-xs text-rose-700 dark:text-rose-300 leading-relaxed',
    text: rejectReplyIn.value,
  });

  const syncLivePreview = () => {
    if (msgDraft.previewTab === 'success') {
      previewTitleEl.textContent = successIn.value;
      previewStatusBannerEl.className =
        'rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-3 text-xs font-semibold text-emerald-700 dark:text-emerald-300';
      previewStatusBannerEl.textContent = isAr
        ? 'JZF-1001 · تم خصم المبلغ وإكمال الطلب فوراً'
        : 'JZF-1001 · Order completed';
    } else if (msgDraft.previewTab === 'processing') {
      previewTitleEl.textContent = procIn.value;
      previewStatusBannerEl.className =
        'rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3 text-xs font-semibold text-amber-800 dark:text-amber-300';
      previewStatusBannerEl.textContent = isAr
        ? 'JZF-1002 · طلبك قيد المعالجة لدى المزود'
        : 'JZF-1002 · Processing with provider';
    } else {
      previewTitleEl.textContent = failIn.value;
      previewStatusBannerEl.className =
        'rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 text-xs font-semibold text-rose-700 dark:text-rose-300';
      previewStatusBannerEl.textContent = isAr
        ? 'تعذر إتمام الطلب أو رصيد غير كافٍ'
        : 'Order could not be completed';
    }
    previewAcceptEl.textContent = acceptReplyIn.value;
    previewRejectEl.textContent = rejectReplyIn.value;
  };

  [successIn, procIn, failIn, acceptReplyIn, rejectReplyIn].forEach((node) =>
    node.addEventListener('input', syncLivePreview)
  );
  syncLivePreview();

  const tabBtns = [
    { id: 'success', label: 'Success' },
    { id: 'processing', label: 'Processing' },
    { id: 'failed', label: 'Failed' },
  ].map((tItem) =>
    el('button', {
      type: 'button',
      className: `px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
        msgDraft.previewTab === tItem.id
          ? 'bg-[#0284C7] text-white'
          : 'border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200'
      }`,
      text: tItem.label,
      onClick: () => {
        msgDraft.previewTab = tItem.id;
        setState({});
      },
    })
  );

  return el(
    'div',
    { className: 'grid grid-cols-1 lg:grid-cols-12 gap-5' },
    // Left Form
    el(
      'form',
      {
        className:
          'lg:col-span-7 rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            const res = await apiFetch('/api/admin/order-messages', {
              method: 'PATCH',
              body: {
                order_title_success: successIn.value.trim(),
                order_title_processing: procIn.value.trim(),
                order_title_failed: failIn.value.trim(),
                default_accept_reply: acceptReplyIn.value.trim(),
                default_reject_reply: rejectReplyIn.value.trim(),
              },
            });
            setState({ settings: res.settings });
            showToast(isAr ? 'تم حفظ رسائل الطلب والردود بنجاح' : 'Order messages saved', 'success');
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el('h2', {
        className: 'text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? 'عناوين نافذة إشعار الطلب والردود الافتراضية' : 'Order Modal Titles & Default Replies',
      }),
      el('div', { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200', text: isAr ? 'عنوان نجاح الطلب' : 'Order Success Title' }),
        successIn
      ),
      el('div', { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200', text: isAr ? 'عنوان قيد التنفيذ' : 'Order Processing Title' }),
        procIn
      ),
      el('div', { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200', text: isAr ? 'عنوان فشل الطلب' : 'Order Failed Title' }),
        failIn
      ),
      el('div', { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200', text: isAr ? 'رد القبول الافتراضي' : 'Default Accept Reply' }),
        acceptReplyIn
      ),
      el('div', { className: 'space-y-1' },
        el('label', { className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200', text: isAr ? 'رد الرفض الافتراضي' : 'Default Reject Reply' }),
        rejectReplyIn
      ),
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2 pt-2' },
        el('button', {
          type: 'submit',
          className:
            'px-5 py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'حفظ' : 'Save',
        }),
        el('button', {
          type: 'button',
          className:
            'px-4 py-2.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
          text: isAr ? 'استرجاع الافتراضيات' : 'Restore Defaults',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/admin/order-messages', {
                method: 'PATCH',
                body: { reset_defaults: true },
              });
              setState({ settings: res.settings });
              showToast(isAr ? 'تم استرجاع الرسائل الافتراضية' : 'Defaults restored', 'success');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        }),
        el('button', {
          type: 'button',
          className:
            'px-4 py-2.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
          text: isAr ? 'إلغاء' : 'Cancel',
          onClick: () => setState({ adminTab: 'overview' }),
        })
      )
    ),

    // Right Live Previews
    el(
      'div',
      { className: 'lg:col-span-5 space-y-4' },
      el(
        'div',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
        },
        el(
          'div',
          { className: 'flex flex-wrap items-center justify-between gap-2' },
          el('h3', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: isAr ? 'المعاينة الحية لعناوين المودال' : 'Live Modal Title Preview',
          }),
          el('div', { className: 'flex items-center gap-1.5' }, ...tabBtns)
        ),
        el(
          'div',
          {
            className:
              'rounded-2xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] p-4 space-y-3',
          },
          previewTitleEl,
          previewStatusBannerEl,
          el(
            'div',
            { className: 'grid grid-cols-2 gap-2 pt-1' },
            el('div', {
              className:
                'py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-center text-xs font-semibold text-slate-700 dark:text-slate-200',
              text: isAr ? 'الرئيسية' : 'Home',
            }),
            el('div', {
              className:
                'py-2 rounded-xl bg-[var(--es-primary,#0284C7)] text-center text-xs font-semibold text-white',
              text: isAr ? 'صفحة الطلب' : 'Order Page',
            })
          )
        )
      ),

      el(
        'div',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-3',
        },
        el('h3', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? 'المعاينة الحية لعرض الرد' : 'Live Reply Display Preview',
        }),
        el(
          'div',
          { className: 'rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-3 space-y-1' },
          el('p', { className: 'text-[11px] font-bold text-emerald-700 dark:text-emerald-300', text: isAr ? 'مثال رد القبول:' : 'Accept Reply Sample:' }),
          previewAcceptEl
        ),
        el(
          'div',
          { className: 'rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 space-y-1' },
          el('p', { className: 'text-[11px] font-bold text-rose-700 dark:text-rose-300', text: isAr ? 'مثال رد الرفض:' : 'Reject Reply Sample:' }),
          previewRejectEl
        )
      )
    )
  );
}
