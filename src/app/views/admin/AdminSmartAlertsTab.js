import { el } from '../../dom.js';
import { svgIcon } from '../../icons.js';
import { apiFetch, loadAdminData, setState, showToast, state } from '../../state.js';

let showBotTokenInput = false;

export function renderSmartAlertsTab() {
  const isAr = state.lang === 'ar';
  const bundle = state.adminSmartAlerts || {
    config: null,
    summary: { sent_24h: 0, failed_24h: 0, stale_pending_orders: 0 },
    logs: [],
  };
  const cfg = bundle.config || {
    enabled: false,
    has_bot_token: false,
    bot_token_masked: '',
    bot_username: '',
    admin_chat_id: '',
    low_balance_enabled: true,
    low_balance_threshold_usd: 20,
    provider_outage_enabled: true,
    pending_orders_enabled: true,
    pending_orders_minutes: 5,
    customer_order_notify_enabled: false,
    in_app_admin_alerts_enabled: true,
    cooldown_minutes: 30,
  };
  const summary = bundle.summary || { sent_24h: 0, failed_24h: 0, stale_pending_orders: 0 };
  const logs = Array.isArray(bundle.logs) ? bundle.logs : [];

  const refreshAlerts = async () => {
    const fresh = await apiFetch('/api/admin/smart-alerts', { silent: true });
    setState({ adminSmartAlerts: fresh });
  };

  const enabledCb = el('input', {
    type: 'checkbox',
    checked: Boolean(cfg.enabled),
    className: 'w-4 h-4 accent-[#0284C7] cursor-pointer',
  });

  const botTokenIn = el('input', {
    type: showBotTokenInput ? 'text' : 'password',
    dir: 'ltr',
    value: '',
    autocomplete: 'off',
    placeholder: cfg.has_bot_token
      ? `${isAr ? 'محفوظ حالياً:' : 'Saved:'} ${cfg.bot_token_masked || '••••••••'}`
      : '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ',
    className:
      'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const adminChatIdIn = el('input', {
    type: 'text',
    dir: 'ltr',
    value: cfg.admin_chat_id || '',
    placeholder: '123456789, -100987654321',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  const lowBalanceCb = el('input', {
    type: 'checkbox',
    checked: cfg.low_balance_enabled !== false,
    className: 'w-4 h-4 accent-[#0284C7] cursor-pointer',
  });
  const lowBalanceThresholdIn = el('input', {
    type: 'number',
    min: '0',
    max: '100000',
    step: '1',
    dir: 'ltr',
    value: String(cfg.low_balance_threshold_usd ?? 20),
    className:
      'w-28 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const providerOutageCb = el('input', {
    type: 'checkbox',
    checked: cfg.provider_outage_enabled !== false,
    className: 'w-4 h-4 accent-[#0284C7] cursor-pointer',
  });

  const pendingOrdersCb = el('input', {
    type: 'checkbox',
    checked: cfg.pending_orders_enabled !== false,
    className: 'w-4 h-4 accent-[#0284C7] cursor-pointer',
  });
  const pendingMinutesIn = el('input', {
    type: 'number',
    min: '1',
    max: '1440',
    step: '1',
    dir: 'ltr',
    value: String(cfg.pending_orders_minutes ?? 5),
    className:
      'w-28 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const customerNotifyCb = el('input', {
    type: 'checkbox',
    checked: Boolean(cfg.customer_order_notify_enabled),
    className: 'w-4 h-4 accent-[#0284C7] cursor-pointer',
  });

  const inAppAdminCb = el('input', {
    type: 'checkbox',
    checked: cfg.in_app_admin_alerts_enabled !== false,
    className: 'w-4 h-4 accent-[#0284C7] cursor-pointer',
  });

  const cooldownMinutesIn = el('input', {
    type: 'number',
    min: '1',
    max: '1440',
    step: '1',
    dir: 'ltr',
    value: String(cfg.cooldown_minutes ?? 30),
    className:
      'w-28 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const severityBadge = (sev) => {
    const map = {
      critical: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 border-rose-200 dark:border-rose-800',
      warning: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800',
      success: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
      info: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border-sky-200 dark:border-sky-800',
    };
    const labels = {
      critical: isAr ? 'حرج' : 'Critical',
      warning: isAr ? 'تحذير' : 'Warning',
      success: isAr ? 'ناجح' : 'Success',
      info: isAr ? 'معلومة' : 'Info',
    };
    return el('span', {
      className: `px-2 py-0.5 rounded-lg border text-[10px] font-bold whitespace-nowrap ${map[sev] || map.info}`,
      text: labels[sev] || sev,
    });
  };

  const statusBadge = (st) => {
    if (st === 'sent') {
      return el('span', {
        className: 'px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold',
        text: isAr ? 'تم الإرسال ✓' : 'Sent ✓',
      });
    }
    if (st === 'failed') {
      return el('span', {
        className: 'px-2 py-0.5 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400 text-[10px] font-bold',
        text: isAr ? 'فشل الإرسال ✕' : 'Failed ✕',
      });
    }
    return el('span', {
      className: 'px-2 py-0.5 rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 text-[10px] font-bold',
      text: isAr ? 'تنبيه داخلي' : 'In-App Only',
    });
  };

  const channelLabel = (ch) => {
    if (ch === 'telegram_customer') return isAr ? 'عميل · تيليجرام' : 'Customer · Telegram';
    if (ch === 'telegram_admin') return isAr ? 'الإدارة · تيليجرام' : 'Admin · Telegram';
    return isAr ? 'الإدارة · داخلي' : 'Admin · In-App';
  };

  const headerCard = el(
    'div',
    {
      className:
        'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 flex flex-wrap items-center justify-between gap-4',
    },
    el(
      'div',
      { className: 'space-y-1 min-w-0' },
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2.5' },
        el('span', {
          className:
            'inline-flex items-center justify-center w-9 h-9 rounded-xl bg-sky-50 dark:bg-sky-950/50 text-[#0284C7] dark:text-[#38BDF8] border border-sky-200 dark:border-sky-800 shrink-0',
        }, svgIcon('bell', 'w-5 h-5')),
        el('h2', {
          className: 'text-base sm:text-lg font-bold text-slate-900 dark:text-white',
          text: isAr ? 'التنبيهات الذكية وإشعارات تيليجرام' : 'Smart Alerts & Telegram Notifications',
        }),
        el('span', {
          className: `px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${
            cfg.enabled
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
          }`,
          text: cfg.enabled ? (isAr ? 'مفعل' : 'Active') : isAr ? 'متوقف' : 'Disabled',
        }),
        cfg.bot_username
          ? el('span', {
              dir: 'ltr',
              className:
                'px-2.5 py-0.5 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-[#0284C7] dark:text-[#38BDF8] text-[11px] font-mono-num font-semibold',
              text: `@${cfg.bot_username}`,
            })
          : null
      ),
      el('p', {
        className: 'text-xs text-slate-500 dark:text-slate-400',
        text: isAr
          ? 'تنبيهات تلقائية للإدارة عند انخفاض رصيد المزودين، توقف المزود المؤقت، أو تأخر الطلبات المعلقة، مع خيار إشعار العملاء عبر تيليجرام.'
          : 'Automatic admin alerts for low provider balance, temporary provider outages, stale pending orders, and optional customer Telegram notifications.',
      })
    ),
    el(
      'div',
      { className: 'flex flex-wrap items-center gap-2 shrink-0' },
      el(
        'button',
        {
          type: 'button',
          className:
            'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] cursor-pointer transition-colors',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/admin/smart-alerts/scan', { method: 'POST' });
              setState({
                adminSmartAlerts: {
                  ...bundle,
                  summary: res.summary || bundle.summary,
                  logs: res.logs || bundle.logs,
                },
              });
              const s = res.scan || {};
              showToast(
                isAr
                  ? `تم الفحص: ${s.providersScanned || 0} مزود | تنبيهات رصيد: ${s.lowBalanceAlerts || 0} | توقفات: ${s.outageAlerts || 0} | طلبات معلقة: ${s.pendingOrdersCount || 0}`
                  : `Scanned ${s.providersScanned || 0} providers | Low bal: ${s.lowBalanceAlerts || 0} | Outages: ${s.outageAlerts || 0} | Pending: ${s.pendingOrdersCount || 0}`,
                'success'
              );
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        },
        svgIcon('refresh', 'w-3.5 h-3.5'),
        el('span', { text: isAr ? 'فحص فوري الآن' : 'Scan Now' })
      ),
      el(
        'button',
        {
          type: 'button',
          className:
            'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer shadow-sm',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/admin/smart-alerts/test', {
                method: 'POST',
                body: { admin_chat_id: adminChatIdIn.value.trim() },
              });
              setState({
                adminSmartAlerts: {
                  ...bundle,
                  summary: res.summary || bundle.summary,
                  logs: res.logs || bundle.logs,
                },
              });
              showToast(
                isAr
                  ? `تم إرسال رسالة الاختبار إلى تيليجرام (${(res.delivered_to || []).join(', ')})`
                  : `Test alert sent to Telegram (${(res.delivered_to || []).join(', ')})`,
                'success'
              );
            } catch (err) {
              await refreshAlerts().catch(() => null);
              showToast(err.message, 'error');
            }
          },
        },
        svgIcon('send', 'w-3.5 h-3.5'),
        el('span', { text: isAr ? 'إرسال اختبار تيليجرام' : 'Send Test Alert' })
      )
    )
  );

  const statsRow = el(
    'div',
    { className: 'grid grid-cols-1 sm:grid-cols-3 gap-3' },
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-sm',
      },
      el('p', {
        className: 'text-[11px] font-semibold text-slate-500 dark:text-slate-400',
        text: isAr ? 'تنبيهات مرسلة خلال 24 ساعة' : 'Sent Alerts (24h)',
      }),
      el('p', {
        className: 'text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-1',
        text: String(summary.sent_24h || 0),
      })
    ),
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-sm',
      },
      el('p', {
        className: 'text-[11px] font-semibold text-slate-500 dark:text-slate-400',
        text: isAr ? 'طلبات معلقة تجاوزت المهلة' : 'Stale Pending Orders',
      }),
      el('p', {
        className: `text-2xl font-bold font-mono-num mt-1 ${
          Number(summary.stale_pending_orders || 0) > 0
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-slate-900 dark:text-white'
        }`,
        text: String(summary.stale_pending_orders || 0),
      })
    ),
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-sm',
      },
      el('p', {
        className: 'text-[11px] font-semibold text-slate-500 dark:text-slate-400',
        text: isAr ? 'محاولات إرسال فاشلة (24 ساعة)' : 'Failed Deliveries (24h)',
      }),
      el('p', {
        className: `text-2xl font-bold font-mono-num mt-1 ${
          Number(summary.failed_24h || 0) > 0
            ? 'text-rose-600 dark:text-rose-400'
            : 'text-slate-900 dark:text-white'
        }`,
        text: String(summary.failed_24h || 0),
      })
    )
  );

  const settingsForm = el(
    'form',
    {
      className:
        'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-5',
      onSubmit: async (e) => {
        e.preventDefault();
        try {
          const payload = {
            enabled: enabledCb.checked,
            admin_chat_id: adminChatIdIn.value.trim(),
            low_balance_enabled: lowBalanceCb.checked,
            low_balance_threshold_usd: Number(lowBalanceThresholdIn.value || 0),
            provider_outage_enabled: providerOutageCb.checked,
            pending_orders_enabled: pendingOrdersCb.checked,
            pending_orders_minutes: Number(pendingMinutesIn.value || 5),
            customer_order_notify_enabled: customerNotifyCb.checked,
            in_app_admin_alerts_enabled: inAppAdminCb.checked,
            cooldown_minutes: Number(cooldownMinutesIn.value || 30),
          };
          const typedToken = botTokenIn.value.trim();
          if (typedToken) {
            payload.bot_token = typedToken;
          }

          const res = await apiFetch('/api/admin/smart-alerts', {
            method: 'PUT',
            body: payload,
          });
          setState({
            adminSmartAlerts: {
              ...bundle,
              config: res.config,
              summary: res.summary || bundle.summary,
            },
          });
          await loadAdminData();
          if (res.bot_verify_error) {
            showToast(
              isAr
                ? `تم حفظ الإعدادات، لكن تعذر التحقق من البوت: ${res.bot_verify_error}`
                : `Saved, but bot check failed: ${res.bot_verify_error}`,
              'error'
            );
          } else {
            showToast(
              isAr
                ? `تم حفظ إعدادات التنبيهات الذكية بنجاح${res.config?.bot_username ? ` (@${res.config.bot_username})` : ''}`
                : 'Smart Alerts configuration saved',
              'success'
            );
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
    },
    // Master toggle
    el(
      'div',
      {
        className:
          'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] p-3.5',
      },
      el(
        'label',
        { className: 'inline-flex items-center gap-2.5 cursor-pointer' },
        enabledCb,
        el('span', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? 'تفعيل نظام التنبيهات الذكية والمراقبة التلقائية' : 'Enable Smart Alerts & Auto-Monitoring',
        })
      ),
      el('span', {
        className: 'text-[11px] text-slate-500 dark:text-slate-400',
        text: isAr ? 'يعمل تلقائياً في الخلفية كل دقيقة ونصف' : 'Runs automatically in the background',
      })
    ),

    // Telegram Bot Credentials
    el(
      'div',
      { className: 'grid grid-cols-1 md:grid-cols-2 gap-4' },
      el(
        'div',
        { className: 'space-y-1.5' },
        el(
          'div',
          { className: 'flex items-center justify-between gap-2' },
          el('label', {
            className: 'text-xs font-semibold text-slate-700 dark:text-slate-200',
            text: isAr ? 'توكن بوت تيليجرام (Bot Token من @BotFather)' : 'Telegram Bot Token (@BotFather)',
          }),
          cfg.has_bot_token
            ? el('button', {
                type: 'button',
                className: 'text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer',
                text: isAr ? 'إزالة التوكن' : 'Clear Token',
                onClick: async () => {
                  try {
                    const res = await apiFetch('/api/admin/smart-alerts', {
                      method: 'PUT',
                      body: { clear_bot_token: true },
                    });
                    setState({
                      adminSmartAlerts: {
                        ...bundle,
                        config: res.config,
                      },
                    });
                    showToast(isAr ? 'تمت إزالة توكن البوت' : 'Bot token cleared', 'success');
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            : null
        ),
        el(
          'div',
          { className: 'flex items-center gap-2' },
          botTokenIn,
          el(
            'button',
            {
              type: 'button',
              className:
                'px-2.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 cursor-pointer shrink-0',
              title: isAr ? 'إظهار/إخفاء' : 'Show/Hide',
              onClick: () => {
                showBotTokenInput = !showBotTokenInput;
                setState({});
              },
            },
            svgIcon(showBotTokenInput ? 'eye-off' : 'eye', 'w-4 h-4')
          )
        ),
        el('p', {
          className: 'text-[11px] text-slate-500 dark:text-slate-400',
          text: cfg.has_bot_token
            ? isAr
              ? 'اترك الحقل فارغاً للإبقاء على التوكن الحالي المحفوظ بأمان.'
              : 'Leave blank to keep the currently saved token.'
            : isAr
              ? 'يُحفظ التوكن في الخادم فقط ولا يُرسل للمتصفح.'
              : 'Stored securely on the server only.',
        })
      ),

      el(
        'div',
        { className: 'space-y-1.5' },
        el('label', {
          className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
          text: isAr ? 'معرف محادثة الإدارة (Admin Chat ID)' : 'Admin Chat ID(s)',
        }),
        adminChatIdIn,
        el('p', {
          className: 'text-[11px] text-slate-500 dark:text-slate-400',
          text: isAr
            ? 'يمكنك إدخال أكثر من معرف مفصولاً بفاصلة، مثل معرف حسابك أو مجموعة الإدارة (احصل عليه من @userinfobot).'
            : 'Supports multiple comma-separated chat or group IDs (get yours from @userinfobot).',
        })
      )
    ),

    // Rules Grid
    el(
      'div',
      { className: 'space-y-3 pt-2 border-t border-sky-100 dark:border-slate-800' },
      el('h3', {
        className: 'text-xs font-bold text-slate-800 dark:text-slate-100',
        text: isAr ? 'قواعد التنبيهات والحدود الذكية' : 'Smart Alert Rules & Thresholds',
      }),

      // Rule 1: Low provider balance
      el(
        'div',
        {
          className:
            'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200/80 dark:border-slate-800 p-3.5 bg-white dark:bg-[#0B0F17]',
        },
        el(
          'label',
          { className: 'flex items-start gap-2.5 cursor-pointer flex-1 min-w-[220px]' },
          lowBalanceCb,
          el(
            'div',
            {},
            el('span', {
              className: 'block text-xs font-bold text-slate-900 dark:text-white',
              text: isAr ? '1. تنبيه انخفاض رصيد أي مزود خارجي' : '1. Low External Provider Balance Alert',
            }),
            el('span', {
              className: 'block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5',
              text: isAr
                ? 'تنبيه فوري عندما يقل رصيد حسابك لدى أي مزود مفعّل عن الحد المحدد بالدولار.'
                : 'Alerts automatically when an active provider balance drops below the USD threshold.',
            })
          )
        ),
        el(
          'div',
          { className: 'flex items-center gap-2' },
          el('span', { className: 'text-[11px] text-slate-600 dark:text-slate-300', text: isAr ? 'الحد الأدنى ($):' : 'Min ($):' }),
          lowBalanceThresholdIn
        )
      ),

      // Rule 2: Provider outages & pauses
      el(
        'div',
        {
          className:
            'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200/80 dark:border-slate-800 p-3.5 bg-white dark:bg-[#0B0F17]',
        },
        el(
          'label',
          { className: 'flex items-start gap-2.5 cursor-pointer flex-1' },
          providerOutageCb,
          el(
            'div',
            {},
            el('span', {
              className: 'block text-xs font-bold text-slate-900 dark:text-white',
              text: isAr ? '2. تنبيه توقف أو أخطاء المزودين المؤقتة' : '2. Provider Outage & Temporary Pause Alert',
            }),
            el('span', {
              className: 'block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5',
              text: isAr
                ? 'ينبهك عند انقطاع الاتصال، وضع الصيانة (130)، أخطاء التوكن (120-123)، أو التوقف المؤقت للضغط (429 / 111).'
                : 'Alerts on connection timeouts, maintenance (130), auth errors (120-123), or rate-limit pauses (429/111).',
            })
          )
        )
      ),

      // Rule 3: Pending orders
      el(
        'div',
        {
          className:
            'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200/80 dark:border-slate-800 p-3.5 bg-white dark:bg-[#0B0F17]',
        },
        el(
          'label',
          { className: 'flex items-start gap-2.5 cursor-pointer flex-1 min-w-[220px]' },
          pendingOrdersCb,
          el(
            'div',
            {},
            el('span', {
              className: 'block text-xs font-bold text-slate-900 dark:text-white',
              text: isAr ? '3. تنبيه الطلبات المعلقة المتأخرة' : '3. Stale Pending Orders Alert',
            }),
            el('span', {
              className: 'block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5',
              text: isAr
                ? 'تنبيه عند بقاء طلبات قيد الانتظار أو المعالجة لمدة تتجاوز المهلة المحددة.'
                : 'Alerts when orders remain pending or processing past the configured wait time.',
            })
          )
        ),
        el(
          'div',
          { className: 'flex items-center gap-2' },
          el('span', { className: 'text-[11px] text-slate-600 dark:text-slate-300', text: isAr ? 'بعد (دقيقة):' : 'After (min):' }),
          pendingMinutesIn
        )
      ),

      // Rule 4: Customer order notifications via Telegram
      el(
        'div',
        {
          className:
            'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200/80 dark:border-slate-800 p-3.5 bg-white dark:bg-[#0B0F17]',
        },
        el(
          'label',
          { className: 'flex items-start gap-2.5 cursor-pointer flex-1' },
          customerNotifyCb,
          el(
            'div',
            {},
            el('span', {
              className: 'block text-xs font-bold text-slate-900 dark:text-white',
              text: isAr ? '4. خيار إشعار العملاء بحالة طلباتهم عبر تيليجرام' : '4. Customer Telegram Order Notifications',
            }),
            el('span', {
              className: 'block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5',
              text: isAr
                ? 'يتيح للعميل ربط حسابه في صفحة «الإشعارات» لاستلام نتيجة الطلب والكود تلقائياً عند الاكتمال أو الاسترجاع.'
                : 'Allows customers to link Telegram in their Notifications page to receive instant order completions/refunds.',
            })
          )
        )
      ),

      // Rule 5 & Cooldown
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-3' },
        el(
          'div',
          {
            className:
              'flex items-center justify-between gap-3 rounded-xl border border-sky-200/80 dark:border-slate-800 p-3.5 bg-white dark:bg-[#0B0F17]',
          },
          el(
            'label',
            { className: 'inline-flex items-center gap-2.5 cursor-pointer' },
            inAppAdminCb,
            el('span', {
              className: 'text-xs font-semibold text-slate-800 dark:text-slate-200',
              text: isAr ? 'إرسال نسخة لجرس الإشعارات داخل الموقع' : 'Also send copy to in-app admin bell',
            })
          )
        ),
        el(
          'div',
          {
            className:
              'flex items-center justify-between gap-3 rounded-xl border border-sky-200/80 dark:border-slate-800 p-3.5 bg-white dark:bg-[#0B0F17]',
          },
          el('span', {
            className: 'text-xs font-semibold text-slate-800 dark:text-slate-200',
            text: isAr ? 'فترة منع تكرار التنبيه (دقيقة)' : 'Alert Cooldown (minutes)',
          }),
          cooldownMinutesIn
        )
      )
    ),

    el(
      'div',
      { className: 'flex justify-end pt-1' },
      el('button', {
        type: 'submit',
        className:
          'px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer shadow-sm',
        text: isAr ? 'حفظ إعدادات التنبيهات الذكية' : 'Save Smart Alert Settings',
      })
    )
  );

  const logsCard = el(
    'div',
    {
      className:
        'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-sm p-5 space-y-4',
    },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3' },
      el(
        'div',
        {},
        el('h3', {
          className: 'text-sm font-bold text-slate-900 dark:text-white',
          text: isAr ? `سجل التنبيهات الذكية (${logs.length})` : `Smart Alert Logs (${logs.length})`,
        }),
        el('p', {
          className: 'text-[11px] text-slate-500 dark:text-slate-400',
          text: isAr ? 'آخر التنبيهات المرسلة للإدارة والعملاء وحالة التسليم' : 'Recent alerts dispatched to admins and customers',
        })
      ),
      el(
        'div',
        { className: 'flex items-center gap-2' },
        el('button', {
          type: 'button',
          className:
            'px-3 py-1.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer',
          text: isAr ? 'تحديث' : 'Refresh',
          onClick: () => refreshAlerts(),
        }),
        logs.length > 0
          ? el('button', {
              type: 'button',
              className:
                'px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-100 cursor-pointer',
              text: isAr ? 'مسح السجل' : 'Clear Logs',
              onClick: async () => {
                try {
                  const res = await apiFetch('/api/admin/smart-alerts/logs', { method: 'DELETE' });
                  setState({
                    adminSmartAlerts: {
                      ...bundle,
                      summary: res.summary || bundle.summary,
                      logs: [],
                    },
                  });
                  showToast(isAr ? 'تم مسح سجل التنبيهات' : 'Alert logs cleared', 'success');
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            })
          : null
      )
    ),

    logs.length === 0
      ? el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400 py-8 text-center',
          text: isAr ? 'لا توجد تنبيهات مسجلة حتى الآن.' : 'No smart alerts logged yet.',
        })
      : el(
          'div',
          { className: 'space-y-2.5 max-h-[520px] overflow-y-auto' },
          ...logs.map((log) =>
            el(
              'div',
              {
                className:
                  'rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/40 dark:bg-[#0B0F17] p-3.5 space-y-1.5',
              },
              el(
                'div',
                { className: 'flex flex-wrap items-center justify-between gap-2' },
                el(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2 min-w-0' },
                  severityBadge(log.severity),
                  el('span', {
                    className: 'text-xs font-bold text-slate-900 dark:text-white',
                    text: log.title,
                  })
                ),
                el(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2 shrink-0' },
                  el('span', {
                    className:
                      'px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold text-slate-600 dark:text-slate-300',
                    text: channelLabel(log.target_channel),
                  }),
                  statusBadge(log.status),
                  el('span', {
                    dir: 'ltr',
                    className: 'text-[10px] font-mono-num text-slate-500 dark:text-slate-400',
                    text: log.created_at,
                  })
                )
              ),
              el('p', {
                className: 'text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed',
                text: log.message,
              }),
              log.error_text
                ? el('p', {
                    className: 'text-[11px] text-rose-600 dark:text-rose-400 font-mono-num',
                    text: `${isAr ? 'تفاصيل الخطأ:' : 'Error:'} ${log.error_text}`,
                  })
                : null
            )
          )
        )
  );

  return el('div', { className: 'space-y-5' }, headerCard, statsRow, settingsForm, logsCard);
}
