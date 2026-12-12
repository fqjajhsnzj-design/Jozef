import { el, isSafeHref, isSafeImagePreviewUrl } from '../dom.js';
import { formatMoney, formatOrderTimestamp, formatUsdPrecise, getCurrencyMeta, getOrderDurationInfo, parseDecimal, roundDecimal, t } from '../i18n.js';
import { compressImageToWebp } from '../imageUtils.js';
import { svgIcon } from '../icons.js';
import {
  apiFetch,
  navigate,
  setState,
  showToast,
  state,
  toggleLanguage,
  toggleTheme,
  uploadCompressedImageData,
} from '../state.js';

function orderStatusMeta(lang, status) {
  const map = {
    pending: {
      text: t(lang, 'filterWaiting'),
      cls: 'text-amber-700 dark:text-amber-300',
      badgeCls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    },
    processing: {
      text: t(lang, 'statusProcessing'),
      cls: 'text-[#0284C7] dark:text-[#38BDF8]',
      badgeCls: 'bg-sky-50 text-[#0284C7] border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800',
    },
    completed: {
      text: t(lang, 'filterAccepted'),
      cls: 'text-emerald-700 dark:text-emerald-400',
      badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
    },
    rejected: {
      text: t(lang, 'filterRejected'),
      cls: 'text-rose-700 dark:text-rose-400',
      badgeCls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
    },
    approved: {
      text: t(lang, 'txApproved'),
      cls: 'text-emerald-700 dark:text-emerald-400',
      badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
    },
  };
  return map[status] || { text: status, cls: 'text-slate-600 dark:text-slate-300', badgeCls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700' };
}

function paymentStatusStyle(lang, status) {
  if (status === 'pending') {
    return {
      label: t(lang, 'paymentUnderReview'),
      cardCls:
        'border-amber-200 dark:border-amber-800/80 bg-amber-50/70 dark:bg-amber-950/35 hover:bg-amber-50 dark:hover:bg-amber-950/50',
      textCls: 'text-amber-700 dark:text-amber-300',
      badgeCls: 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200',
    };
  }
  if (status === 'rejected') {
    return {
      label: t(lang, 'paymentRejected'),
      cardCls:
        'border-rose-200 dark:border-rose-800/80 bg-rose-50/70 dark:bg-rose-950/35 hover:bg-rose-50 dark:hover:bg-rose-950/50',
      textCls: 'text-rose-700 dark:text-rose-300',
      badgeCls: 'bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200',
    };
  }
  return {
    label: t(lang, 'paymentAccepted'),
    cardCls:
      'border-emerald-200 dark:border-emerald-800/80 bg-emerald-50/70 dark:bg-emerald-950/35 hover:bg-emerald-50 dark:hover:bg-emerald-950/50',
    textCls: 'text-emerald-700 dark:text-emerald-300',
    badgeCls: 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200',
  };
}

function matchesDateRange(createdAt, fromDate, toDate) {
  const datePart = String(createdAt || '').slice(0, 10);
  if (fromDate && datePart < fromDate) return false;
  if (toDate && datePart > toDate) return false;
  return true;
}

// ==================== MY PAYMENTS SECTION & PAGE («دفعاتي») ====================

export function renderMyPaymentsSection(showHeaderLink = true) {
  const { lang, transactions, userDeposits, expandedPaymentIds, currency, settings } = state;
  const rates = settings.exchange_rates || { USD: 1 };
  const depList = Array.isArray(userDeposits) ? userDeposits : [];
  const depById = new Map(depList.map((d) => [Number(d.id), d]));
  const seenDepIds = new Set();
  const depositsFromTx = (transactions || [])
    .filter((tx) => tx.type === 'deposit')
    .map((tx) => {
      if (tx.deposit_id) seenDepIds.add(Number(tx.deposit_id));
      const linked = tx.deposit_id ? depById.get(Number(tx.deposit_id)) : null;
      return {
        ...tx,
        status: linked?.status || tx.status,
        rejection_reason: linked?.rejection_reason || tx.rejection_reason || '',
        proof_url: linked?.proof_url || tx.proof_url || '',
        custom_fields_json: linked?.custom_fields_json || tx.custom_fields_json || '{}',
        deposit_currency: linked?.deposit_currency || tx.deposit_currency || 'USD',
        local_amount: linked?.local_amount ?? tx.local_amount ?? 0,
        sam_invoice_id: linked?.sam_invoice_id || tx.sam_invoice_id || '',
        sam_pay_url: linked?.sam_pay_url || tx.sam_pay_url || '',
        sam_status: linked?.sam_status || tx.sam_status || '',
        fee_percent: Number(linked?.fee_percent ?? tx.fee_percent ?? 0),
        fee_amount_usd: Number(linked?.fee_amount_usd ?? tx.fee_amount_usd ?? 0),
        gross_amount_usd: Number(linked?.gross_amount_usd ?? tx.gross_amount_usd ?? 0),
      };
    });
  const unlinkedDeps = depList
    .filter((d) => !seenDepIds.has(Number(d.id)))
    .map((d) => ({
      ...d,
      id: `dep-${d.id}`,
      deposit_id: d.id,
      payment_method: d.payment_method || d.method_name_ar || d.method_name_en || t(lang, 'txDeposit'),
    }));
  const deposits = [...unlinkedDeps, ...depositsFromTx];

  const toggleExpand = (id) => {
    const exists = expandedPaymentIds.includes(id);
    const next = exists
      ? expandedPaymentIds.filter((item) => item !== id)
      : [...expandedPaymentIds, id];
    setState({ expandedPaymentIds: next });
  };

  return el(
    'section',
    { className: 'space-y-3' },
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el(
        'div',
        {},
        el('h2', {
          className: 'text-lg font-bold text-slate-900 dark:text-white',
          text: t(lang, 'myPayments'),
        }),
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400',
          text: t(lang, 'myPaymentsSubtitle'),
        })
      ),
      showHeaderLink
        ? el('button', {
            type: 'button',
            className:
              'px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold transition-all whitespace-nowrap cursor-pointer shadow-sm',
            text: t(lang, 'addBalance'),
            onClick: () => navigate('recharge'),
          })
        : null
    ),

    deposits.length === 0
      ? el(
          'div',
          {
            className:
              'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 text-center text-sm text-slate-500 dark:text-slate-400',
          },
          t(lang, 'paymentsEmpty')
        )
      : el(
          'div',
          { className: 'grid grid-cols-1 md:grid-cols-2 gap-3' },
          ...deposits.map((dep) => {
            const st = paymentStatusStyle(lang, dep.status);
            const isExpanded = expandedPaymentIds.includes(dep.id);
            const opNumber = dep.reference_code || `PAY-${dep.id}`;

            return el(
              'div',
              {
                role: 'button',
                tabIndex: 0,
                'aria-expanded': String(isExpanded),
                className: `rounded-2xl border p-4 transition-all cursor-pointer select-none ${st.cardCls}`,
                onClick: () => toggleExpand(dep.id),
                onKeydown: (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleExpand(dep.id);
                  }
                },
              },
              el(
                'div',
                { className: 'flex items-center justify-between gap-3' },
                el(
                  'div',
                  { className: 'min-w-0 space-y-0.5' },
                  el('p', {
                    className: 'text-sm font-bold text-slate-900 dark:text-white truncate',
                    text: dep.payment_method || t(lang, 'txDeposit'),
                  }),
                  el('p', {
                    className: 'text-xs font-mono-num text-slate-500 dark:text-slate-400',
                    text: opNumber,
                  })
                ),
                el(
                  'div',
                  { className: 'text-end shrink-0 space-y-1' },
                  el('p', {
                    className: 'text-base font-bold font-mono-num text-slate-900 dark:text-white',
                    text: formatMoney(dep.amount_usd, currency, rates),
                  }),
                  Number(dep.fee_amount_usd || 0) > 0 || Number(dep.fee_percent || 0) > 0
                    ? el('p', {
                        className: 'text-[10px] font-mono-num text-amber-700 dark:text-amber-300',
                        text:
                          lang === 'ar'
                            ? `المرسل: ${formatMoney(dep.gross_amount_usd || dep.amount_usd, currency, rates)} · عمولة -${Number(dep.fee_percent || 0)}%`
                            : `Gross: ${formatMoney(dep.gross_amount_usd || dep.amount_usd, currency, rates)} · Fee -${Number(dep.fee_percent || 0)}%`,
                      })
                    : null,
                  dep.deposit_currency && dep.deposit_currency !== 'USD' && Number(dep.local_amount) > 0
                    ? el('p', {
                        className: 'text-[11px] font-mono-num text-slate-500 dark:text-slate-400',
                        text: `${Number(dep.local_amount)} ${dep.deposit_currency}`,
                      })
                    : null,
                  el('span', {
                    className: `inline-block rounded-lg px-2 py-0.5 text-[11px] font-bold ${st.badgeCls}`,
                    text: st.label,
                  })
                )
              ),

              dep.status === 'pending' && dep.sam_invoice_id
                ? (() => {
                    const depIdNum = Number(dep.deposit_id || String(dep.id).replace('dep-', ''));
                    const inlineRef = el('input', {
                      type: 'text',
                      value: dep.reference_code && dep.reference_code !== dep.sam_invoice_id ? dep.reference_code : '',
                      placeholder: lang === 'ar' ? 'رقم العملية للتحقق...' : 'Transaction Ref...',
                      className:
                        'flex-1 min-w-[min(100%,140px)] rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
                      onClick: (e) => e.stopPropagation(),
                    });
                    const verifyBtn = el('button', {
                      type: 'button',
                      className:
                        'px-3 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60',
                      text: lang === 'ar' ? 'تحقق من الدفع' : 'Verify Payment',
                      onClick: async (e) => {
                        e.stopPropagation();
                        const txRef = inlineRef.value.trim();
                        if (!txRef) {
                          showToast(lang === 'ar' ? 'يرجى إدخال رقم العملية للتحقق' : 'Enter transaction reference', 'error');
                          inlineRef.focus();
                          return;
                        }
                        verifyBtn.disabled = true;
                        try {
                          const res = await apiFetch(`/api/deposits/${depIdNum}/verify`, {
                            method: 'POST',
                            body: { transactionRef: txRef },
                          });
                          const [depRes, txRes] = await Promise.all([
                            apiFetch('/api/deposits', { silent: true }).catch(() => null),
                            apiFetch('/api/wallet/transactions', { silent: true }).catch(() => null),
                          ]);
                          setState({
                            user: res?.user || state.user,
                            userDeposits: depRes?.deposits || state.userDeposits,
                            transactions: txRes?.transactions || state.transactions,
                            walletSummary: txRes?.summary || state.walletSummary,
                          });
                          showToast(
                            lang === 'ar' ? 'تم تأكيد الدفع وإضافة الرصيد بنجاح ✅' : 'Payment verified & credited ✅',
                            'success'
                          );
                        } catch (err) {
                          showToast(err.message, 'error');
                        } finally {
                          verifyBtn.disabled = false;
                        }
                      },
                    });
                    const checkInvBtn = el('button', {
                      type: 'button',
                      className:
                        'px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-[11px] font-semibold text-[#0284C7] dark:text-[#38BDF8] cursor-pointer whitespace-nowrap disabled:opacity-60',
                      text: lang === 'ar' ? 'تحديث حالة الفاتورة' : 'Check Invoice Status',
                      onClick: async (e) => {
                        e.stopPropagation();
                        checkInvBtn.disabled = true;
                        try {
                          const res = await apiFetch(`/api/deposits/${depIdNum}/check-invoice`, {
                            method: 'POST',
                          });
                          const isPaid = Boolean(res?.paid || res?.verified || res?.deposit?.status === 'approved');
                          const isExpired = Boolean(res?.expired || res?.deposit?.status === 'rejected');
                          if (isPaid || isExpired) {
                            const [depRes, txRes] = await Promise.all([
                              apiFetch('/api/deposits', { silent: true }).catch(() => null),
                              apiFetch('/api/wallet/transactions', { silent: true }).catch(() => null),
                            ]);
                            setState({
                              user: res?.user || state.user,
                              userDeposits: depRes?.deposits || state.userDeposits,
                              transactions: txRes?.transactions || state.transactions,
                              walletSummary: txRes?.summary || state.walletSummary,
                            });
                          }
                          if (isPaid) {
                            showToast(
                              lang === 'ar' ? 'تم تأكيد الدفع وإضافة الرصيد بنجاح ✅' : 'Payment confirmed & credited ✅',
                              'success'
                            );
                          } else if (isExpired) {
                            showToast(
                              lang === 'ar' ? 'انتهت صلاحية الفاتورة' : 'Invoice expired',
                              'error'
                            );
                          } else {
                            showToast(
                              lang === 'ar' ? 'الفاتورة لا تزال بانتظار الدفع' : 'Invoice still awaiting payment',
                              'info'
                            );
                          }
                        } catch (err) {
                          showToast(err.message, 'error');
                        } finally {
                          checkInvBtn.disabled = false;
                        }
                      },
                    });
                    return el(
                      'div',
                      {
                        className: 'mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-white/10 flex flex-wrap items-center gap-2',
                        onClick: (e) => e.stopPropagation(),
                      },
                      dep.sam_pay_url && isSafeHref(dep.sam_pay_url, false)
                        ? el('a', {
                            href: dep.sam_pay_url,
                            target: '_blank',
                            rel: 'noopener noreferrer',
                            className:
                              'px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-[11px] font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline whitespace-nowrap',
                            text: lang === 'ar' ? 'فتح رابط الدفع ↗' : 'Pay Link ↗',
                          })
                        : null,
                      checkInvBtn,
                      inlineRef,
                      verifyBtn
                    );
                  })()
                : null,

              dep.status === 'rejected' && dep.rejection_reason
                ? el(
                    'div',
                    {
                      className:
                        'mt-2.5 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/60 px-3 py-2 text-xs text-rose-700 dark:text-rose-200',
                    },
                    el('span', {
                      className: 'font-bold',
                      text: lang === 'ar' ? 'سبب الرفض: ' : 'Rejection Reason: ',
                    }),
                    el('span', { text: dep.rejection_reason })
                  )
                : null,

              isExpanded
                ? el(
                    'div',
                    {
                      className:
                        'mt-3 pt-3 border-t border-slate-200/70 dark:border-white/10 grid grid-cols-2 gap-3 text-xs',
                    },
                    el(
                      'div',
                      {},
                      el('p', {
                        className: 'text-slate-500 dark:text-slate-400',
                        text: t(lang, 'operationNumber'),
                      }),
                      el('p', {
                        className: 'font-mono-num font-bold text-slate-900 dark:text-white mt-0.5',
                        text: opNumber,
                      })
                    ),
                    el(
                      'div',
                      {},
                      el('p', {
                        className: 'text-slate-500 dark:text-slate-400',
                        text: Number(dep.fee_amount_usd || 0) > 0 || Number(dep.fee_percent || 0) > 0
                          ? lang === 'ar' ? 'الصافي المضاف' : 'Net Credited'
                          : t(lang, 'totalAmountLabel'),
                      }),
                      el('p', {
                        className: 'font-mono-num font-bold text-slate-900 dark:text-white mt-0.5',
                        text: formatMoney(dep.amount_usd, currency, rates),
                      }),
                      Number(dep.fee_amount_usd || 0) > 0 || Number(dep.fee_percent || 0) > 0
                        ? el('p', {
                            className: 'font-mono-num text-[10px] text-amber-700 dark:text-amber-300 mt-0.5',
                            text:
                              lang === 'ar'
                                ? `المرسل: ${formatMoney(dep.gross_amount_usd || dep.amount_usd, currency, rates)} · عمولة -${Number(dep.fee_percent || 0)}%`
                                : `Gross: ${formatMoney(dep.gross_amount_usd || dep.amount_usd, currency, rates)} · Fee -${Number(dep.fee_percent || 0)}%`,
                          })
                        : null
                    ),
                    el(
                      'div',
                      {},
                      el('p', {
                        className: 'text-slate-500 dark:text-slate-400',
                        text: t(lang, 'valueLabel'),
                      }),
                      el('p', {
                        className: 'font-mono-num font-semibold text-slate-700 dark:text-slate-200 mt-0.5',
                        text: `$${Number(dep.amount_usd).toFixed(2)} USD`,
                      })
                    ),
                    el(
                      'div',
                      {},
                      el('p', {
                        className: 'text-slate-500 dark:text-slate-400',
                        text: t(lang, 'dateLabel'),
                      }),
                      el('p', {
                        className: 'font-mono-num font-semibold text-slate-700 dark:text-slate-200 mt-0.5',
                        text: dep.created_at,
                      })
                    ),
                    dep.note
                      ? el(
                          'div',
                          { className: 'col-span-2' },
                          el('p', {
                            className: 'text-slate-600 dark:text-slate-300',
                            text: dep.note,
                          })
                        )
                      : null
                  )
                : null
            );
          })
        )
  );
}

export function renderPaymentsPageView() {
  const { lang } = state;
  return el(
    'div',
    { className: 'space-y-6' },
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el('h1', {
        className: 'text-xl font-bold text-slate-900 dark:text-white',
        text: t(lang, 'myPayments'),
      }),
      el('button', {
        type: 'button',
        className:
          'px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer',
        text: t(lang, 'wallet'),
        onClick: () => navigate('wallet'),
      })
    ),
    renderMyPaymentsSection(true)
  );
}

// ==================== WALLET VIEW («المحفظة») ====================

export function renderWalletView() {
  const { lang, user, transactions, walletSummary, walletFilter, currency, settings } = state;
  const rates = settings.exchange_rates || { USD: 1 };

  const currentBal = Number(user?.balance_usd ?? walletSummary.current_balance_usd ?? 0);
  const totalPurchases = Number(walletSummary.total_purchases_usd || 0);
  const totalIncoming = Number(walletSummary.total_incoming_usd || 0);
  const debitBalance = Number(user?.debit_balance_usd ?? walletSummary.debit_balance_usd ?? 0);

  // 4 Colored Summary Cards
  const summaryCards = [
    {
      label: t(lang, 'walletCurrentCard'),
      value: formatMoney(currentBal, currency, rates),
      sub: `$${currentBal.toFixed(2)} USD`,
      cls: 'bg-emerald-600 dark:bg-emerald-700 text-white border-emerald-500/40',
    },
    {
      label: t(lang, 'walletPurchasesCard'),
      value: formatMoney(totalPurchases, currency, rates),
      sub: `$${totalPurchases.toFixed(2)} USD`,
      cls: 'bg-[#0284C7] dark:bg-[#0369A1] text-white border-sky-500/40',
    },
    {
      label: t(lang, 'walletIncomingCard'),
      value: formatMoney(totalIncoming, currency, rates),
      sub: `$${totalIncoming.toFixed(2)} USD`,
      cls: 'bg-[#0369A1] dark:bg-[#075985] text-white border-sky-500/40',
    },
    {
      label: t(lang, 'walletDebitCard'),
      value: formatMoney(debitBalance, currency, rates),
      sub: `$${debitBalance.toFixed(2)} USD`,
      cls: 'bg-slate-800 dark:bg-[#111827] text-white border-slate-700',
    },
  ];

  // Date & Type Filtering for Ledger
  const dateFiltered = transactions.filter((tx) =>
    matchesDateRange(tx.created_at, walletFilter.from, walletFilter.to)
  );
  const allCount = dateFiltered.length;
  const purchasesCount = dateFiltered.filter((tx) => tx.type === 'purchase').length;
  const refundsCount = dateFiltered.filter((tx) => tx.type === 'refund').length;

  const finalTransactions = dateFiltered.filter((tx) => {
    if (walletFilter.type === 'purchase') return tx.type === 'purchase';
    if (walletFilter.type === 'refund') return tx.type === 'refund';
    return true;
  });

  const filteredTotalUsd = finalTransactions.reduce(
    (sum, tx) => sum + Math.abs(Number(tx.amount_usd || 0)),
    0
  );

  const fromInput = el('input', {
    type: 'date',
    value: walletFilter.from,
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const toInput = el('input', {
    type: 'date',
    value: walletFilter.to,
    className:
      'rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });

  const txTypeLabel = (type) => {
    const map = {
      deposit: t(lang, 'txDeposit'),
      purchase: t(lang, 'txPurchase'),
      refund: t(lang, 'txRefund'),
      admin_adjust: t(lang, 'txAdminAdjust'),
    };
    return map[type] || type;
  };

  return el(
    'div',
    { className: 'space-y-6' },
    // Top Header Row
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el('h1', {
        className: 'text-xl font-bold text-slate-900 dark:text-white',
        text: t(lang, 'wallet'),
      }),
      el(
        'button',
        {
          type: 'button',
          className:
            'inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold transition-all cursor-pointer shadow-sm',
          onClick: () => navigate('recharge'),
        },
        svgIcon('plus-circle', 'w-4 h-4'),
        el('span', { text: t(lang, 'addBalance') })
      )
    ),

    // 1. 4 Colored Cards at the top
    el(
      'div',
      { className: 'grid grid-cols-2 lg:grid-cols-4 gap-3.5' },
      ...summaryCards.map((card) =>
        el(
          'div',
          {
            className: `rounded-2xl border p-4 sm:p-5 shadow-sm space-y-1.5 ${card.cls}`,
          },
          el('p', { className: 'text-xs font-medium text-white/85', text: card.label }),
          el('p', {
            className: 'text-lg sm:text-2xl font-bold font-mono-num text-white',
            text: card.value,
          }),
          el('p', {
            className: 'text-[11px] font-mono-num text-white/75',
            text:
              card.label === t(lang, 'walletDebitCard') && user?.debit_enabled
                ? `${card.sub} / ${lang === 'ar' ? 'السقف:' : 'Limit:'} $${Number(user.debit_limit_usd || 0).toFixed(2)}`
                : card.sub,
          })
        )
      )
    ),

    // Quick Store Card Redeem Bar in Wallet
    (() => {
      const cardInput = el('input', {
        type: 'text',
        dir: 'ltr',
        placeholder: lang === 'ar' ? 'أدخل كود بطاقة JOZEF CARD للشحن الفوري...' : 'Enter JOZEF CARD gift card code...',
        className:
          'flex-1 min-w-[min(100%,200px)] rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs font-mono-num uppercase text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
      });
      return el(
        'form',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 flex flex-wrap items-center gap-3 shadow-sm',
          onSubmit: async (e) => {
            e.preventDefault();
            const cardCode = cardInput.value.trim();
            if (!cardCode) return;
            try {
              const res = await apiFetch('/api/wallet/redeem-card', {
                method: 'POST',
                body: { card_code: cardCode },
              });
              cardInput.value = '';
              setState({ user: res.user });
              showToast(
                lang === 'ar'
                  ? `تم شحن $${Number(res.amount_usd).toFixed(2)} من البطاقة بنجاح`
                  : `Redeemed $${Number(res.amount_usd).toFixed(2)} successfully`,
                'success'
              );
              await navigate('wallet');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        },
        el(
          'div',
          { className: 'flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100' },
          svgIcon('gift', 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8]'),
          el('span', { text: t(lang, 'redeemCardTitle') })
        ),
        cardInput,
        el('button', {
          type: 'submit',
          className:
            'px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
          text: t(lang, 'redeemCardBtn'),
        })
      );
    })(),

    // 2. Directly below the 4 colored cards: "دفعاتي" (My Payments) section!
    renderMyPaymentsSection(false),

    // 3. Date Filters + Type Filter Buttons with Counts + Total + Wallet Ledger
    el(
      'section',
      { className: 'space-y-4 pt-2 border-t border-sky-200/80 dark:border-slate-800' },
      el('h2', {
        className: 'text-lg font-bold text-slate-900 dark:text-white',
        text: t(lang, 'walletLedger'),
      }),

      // Date Filter Row ("من", "إلى", زر "بحث")
      el(
        'form',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 flex flex-wrap items-end gap-3 shadow-sm',
          onSubmit: (e) => {
            e.preventDefault();
            setState({
              walletFilter: {
                ...walletFilter,
                from: fromInput.value,
                to: toInput.value,
              },
            });
          },
        },
        el(
          'div',
          { className: 'flex-1 min-w-[min(100%,140px)] space-y-1' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300',
            text: t(lang, 'fromLabel'),
          }),
          fromInput
        ),
        el(
          'div',
          { className: 'flex-1 min-w-[min(100%,140px)] space-y-1' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300',
            text: t(lang, 'toLabel'),
          }),
          toInput
        ),
        el(
          'div',
          { className: 'flex items-center gap-2' },
          el('button', {
            type: 'submit',
            className:
              'px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer',
            text: t(lang, 'searchBtn'),
          }),
          walletFilter.from || walletFilter.to
            ? el('button', {
                type: 'button',
                className:
                  'px-3 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer',
                text: t(lang, 'resetBtn'),
                onClick: () =>
                  setState({ walletFilter: { from: '', to: '', type: 'all' } }),
              })
            : null
        )
      ),

      // Filter Tabs with Counts + Total Amount
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-3' },
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          ...[
            { id: 'all', label: `${t(lang, 'filterAll')} (${allCount})` },
            { id: 'purchase', label: `${t(lang, 'filterOrders')} (${purchasesCount})` },
            { id: 'refund', label: `${t(lang, 'filterRefunds')} (${refundsCount})` },
          ].map((tab) =>
            el('button', {
              type: 'button',
              className: `px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                walletFilter.type === tab.id
                  ? 'bg-[#0284C7] text-white shadow-sm'
                  : 'bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-300 border border-sky-200 dark:border-slate-800 hover:bg-sky-50 dark:hover:bg-slate-800'
              }`,
              text: tab.label,
              onClick: () =>
                setState({ walletFilter: { ...walletFilter, type: tab.id } }),
            })
          )
        ),
        el(
          'div',
          { className: 'text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300' },
          el('span', { text: `${t(lang, 'totalAmountLabel')}: ` }),
          el('span', {
            className: 'font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]',
            text: formatMoney(filteredTotalUsd, currency, rates),
          })
        )
      ),

      // Filtered Transactions List
      finalTransactions.length === 0
        ? el('p', {
            className:
              'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-8 text-center text-sm text-slate-500 dark:text-slate-400',
            text: t(lang, 'txEmpty'),
          })
        : el(
            'div',
            {
              className:
                'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] divide-y divide-sky-100 dark:divide-slate-800 shadow-sm',
            },
            ...finalTransactions.map((tx) => {
              const st = orderStatusMeta(lang, tx.status);
              const isPositive = Number(tx.amount_usd) >= 0;
              return el(
                'div',
                { className: 'p-4 flex items-center justify-between gap-4' },
                el(
                  'div',
                  { className: 'min-w-0 space-y-1' },
                  el('p', {
                    className: 'text-sm font-semibold text-slate-900 dark:text-white',
                    text: `${txTypeLabel(tx.type)} · ${tx.payment_method}`,
                  }),
                  el('p', {
                    className: 'text-xs text-slate-500 dark:text-slate-400 truncate',
                    text: `${tx.reference_code} ${tx.note ? `— ${tx.note}` : ''} · ${tx.created_at}`,
                  })
                ),
                el(
                  'div',
                  { className: 'text-end shrink-0 space-y-0.5' },
                  el('p', {
                    className: `text-sm font-bold font-mono-num ${
                      isPositive
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`,
                    text: `${isPositive ? '+' : ''}${formatMoney(tx.amount_usd, currency, rates)}`,
                  }),
                  el('p', {
                    className: `text-[11px] font-semibold ${st.cls}`,
                    text: st.text,
                  })
                )
              );
            })
          )
    )
  );
}

// ==================== MY ORDERS VIEW («طلباتي») ====================

let ordersViewTab = 'orders';

export function renderOrdersView() {
  const { lang, orders, ordersFilter, currency, settings } = state;
  const isAr = lang === 'ar';
  const rates = settings.exchange_rates || { USD: 1 };

  const refreshDepositHistory = async () => {
    try {
      const [depRes, txRes] = await Promise.all([
        apiFetch('/api/deposits', { silent: true }).catch(() => null),
        apiFetch('/api/wallet/transactions', { silent: true }).catch(() => null),
      ]);
      setState({
        ...(depRes?.deposits ? { userDeposits: depRes.deposits } : {}),
        ...(txRes?.transactions ? { transactions: txRes.transactions } : {}),
        ...(txRes?.summary ? { walletSummary: txRes.summary } : {}),
      });
    } catch {
      // ignore silent refresh errors
    }
  };

  const tabSwitcher = el(
    'div',
    {
      className:
        'inline-flex flex-wrap items-center gap-1.5 rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-1.5 shadow-sm',
    },
    el('button', {
      type: 'button',
      className: `px-4 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
        ordersViewTab === 'orders'
          ? 'bg-[#0284C7] text-white'
          : 'text-slate-600 dark:text-slate-300 hover:bg-sky-50 dark:hover:bg-slate-800'
      }`,
      text: isAr ? `طلبات الشراء (${orders.length})` : `Purchase Orders (${orders.length})`,
      onClick: () => {
        ordersViewTab = 'orders';
        setState({});
      },
    }),
    el('button', {
      type: 'button',
      className: `px-4 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
        ordersViewTab === 'deposits'
          ? 'bg-[#0284C7] text-white'
          : 'text-slate-600 dark:text-slate-300 hover:bg-sky-50 dark:hover:bg-slate-800'
      }`,
      text: isAr ? 'سجل طلبات الإيداع' : 'Deposit Requests',
      onClick: () => {
        ordersViewTab = 'deposits';
        setState({});
        refreshDepositHistory();
      },
    })
  );

  if (ordersViewTab === 'deposits') {
    return el(
      'div',
      { className: 'space-y-5' },
      el(
        'div',
        { className: 'flex items-center justify-between gap-4' },
        el('h1', {
          className: 'text-xl font-bold text-slate-900 dark:text-white',
          text: t(lang, 'myOrders'),
        }),
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer',
            onClick: () => refreshDepositHistory(),
          },
          svgIcon('refresh', 'w-3.5 h-3.5'),
          el('span', { text: isAr ? 'تحديث' : 'Refresh' })
        )
      ),
      tabSwitcher,
      renderMyPaymentsSection(true)
    );
  }

  const fromInput = el('input', {
    type: 'date',
    value: ordersFilter.from,
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const toInput = el('input', {
    type: 'date',
    value: ordersFilter.to,
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
  });
  const searchInput = el('input', {
    type: 'text',
    value: ordersFilter.search,
    placeholder: t(lang, 'searchOrdersPlaceholder'),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  // Apply date & text search before computing status counts
  const baseFiltered = orders.filter((ord) => {
    if (!matchesDateRange(ord.created_at, ordersFilter.from, ordersFilter.to)) return false;
    const q = ordersFilter.search.trim().toLowerCase();
    if (q) {
      const hay = `${ord.order_code} ${ord.product_name_ar} ${ord.product_name_en} ${ord.customer_inputs_json}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const countAll = baseFiltered.length;
  const countAccepted = baseFiltered.filter((o) => o.status === 'completed').length;
  const countWaiting = baseFiltered.filter(
    (o) => o.status === 'pending' || o.status === 'processing'
  ).length;
  const countRejected = baseFiltered.filter((o) => o.status === 'rejected').length;

  const finalOrders = baseFiltered.filter((ord) => {
    if (ordersFilter.status === 'completed') return ord.status === 'completed';
    if (ordersFilter.status === 'pending')
      return ord.status === 'pending' || ord.status === 'processing';
    if (ordersFilter.status === 'rejected') return ord.status === 'rejected';
    return true;
  });

  const filteredTotalUsd = finalOrders.reduce(
    (sum, ord) => sum + Number(ord.total_price_usd || 0),
    0
  );

  return el(
    'div',
    { className: 'space-y-5' },
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el('h1', {
        className: 'text-xl font-bold text-slate-900 dark:text-white',
        text: t(lang, 'myOrders'),
      }),
      el(
        'button',
        {
          type: 'button',
          className:
            'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer',
          onClick: () => navigate('orders'),
        },
        svgIcon('refresh', 'w-3.5 h-3.5'),
        el('span', { text: lang === 'ar' ? 'تحديث' : 'Refresh' })
      )
    ),
    tabSwitcher,

    // Date & Search Filters ("من", "إلى", "بحث", زر بحث، زر "إعادة تعيين")
    el(
      'form',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 space-y-3 shadow-sm',
        onSubmit: (e) => {
          e.preventDefault();
          setState({
            ordersFilter: {
              ...ordersFilter,
              from: fromInput.value,
              to: toInput.value,
              search: searchInput.value,
            },
          });
        },
      },
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-12 gap-3 items-end' },
        el(
          'div',
          { className: 'sm:col-span-3 space-y-1' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300',
            text: t(lang, 'fromLabel'),
          }),
          fromInput
        ),
        el(
          'div',
          { className: 'sm:col-span-3 space-y-1' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300',
            text: t(lang, 'toLabel'),
          }),
          toInput
        ),
        el(
          'div',
          { className: 'sm:col-span-6 space-y-1' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-600 dark:text-slate-300',
            text: t(lang, 'searchBtn'),
          }),
          searchInput
        )
      ),
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        el('button', {
          type: 'submit',
          className:
            'px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer',
          text: t(lang, 'searchBtn'),
        }),
        el('button', {
          type: 'button',
          className:
            'px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer',
          text: t(lang, 'resetBtn'),
          onClick: () =>
            setState({
              ordersFilter: { from: '', to: '', search: '', status: 'all' },
            }),
        })
      )
    ),

    // Status Filter Tabs ("الكل"، "مقبول"، "انتظار"، "مرفوض") + Total
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3' },
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        ...[
          { id: 'all', label: `${t(lang, 'filterAll')} (${countAll})` },
          { id: 'completed', label: `${t(lang, 'filterAccepted')} (${countAccepted})` },
          { id: 'pending', label: `${t(lang, 'filterWaiting')} (${countWaiting})` },
          { id: 'rejected', label: `${t(lang, 'filterRejected')} (${countRejected})` },
        ].map((tab) =>
          el('button', {
            type: 'button',
            className: `px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              ordersFilter.status === tab.id
                ? 'bg-[#0284C7] text-white shadow-sm'
                : 'bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-300 border border-sky-200 dark:border-slate-800 hover:bg-sky-50 dark:hover:bg-slate-800'
            }`,
            text: tab.label,
            onClick: () =>
              setState({ ordersFilter: { ...ordersFilter, status: tab.id } }),
          })
        )
      ),
      el(
        'div',
        { className: 'text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300' },
        el('span', { text: `${t(lang, 'totalAmountLabel')}: ` }),
        el('span', {
          className: 'font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]',
          text: formatMoney(filteredTotalUsd, currency, rates),
        })
      )
    ),

    // Orders List
    finalOrders.length === 0
      ? el(
          'div',
          {
            className:
              'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-10 text-center space-y-3 shadow-sm',
          },
          el('p', {
            className: 'text-sm text-slate-500 dark:text-slate-400',
            text: t(lang, 'ordersEmpty'),
          }),
          el('button', {
            type: 'button',
            className:
              'px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer transition-all',
            text: t(lang, 'allCategories'),
            onClick: () => navigate('store'),
          })
        )
      : el(
          'div',
          { className: 'space-y-3' },
          ...finalOrders.map((ord) => {
            const st = orderStatusMeta(lang, ord.status);
            const dur = getOrderDurationInfo(ord, lang);
            const isApiOrder =
              String(ord.source || ord.order_source || '').trim().toLowerCase() === 'api';
            let inputsObj = {};
            try {
              inputsObj = JSON.parse(ord.customer_inputs_json || '{}');
            } catch {
              inputsObj = {};
            }
            const inputSummary = Object.entries(inputsObj)
              .map(([k, v]) => `${k}: ${v}`)
              .join(' · ');

            return el(
              'button',
              {
                type: 'button',
                className:
                  'w-full text-start rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 sm:p-5 space-y-2.5 hover:border-[#0EA5E9] dark:hover:border-[#38BDF8] hover:shadow-sm transition-all cursor-pointer',
                onClick: () => navigate('order-details', { order: ord }),
              },
              el(
                'div',
                { className: 'flex flex-wrap items-center justify-between gap-2' },
                el(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 min-w-0' },
                  el('span', { className: 'font-mono-num font-semibold text-slate-700 dark:text-slate-200', text: ord.order_code }),
                  isApiOrder
                    ? el('span', {
                        dir: 'ltr',
                        title: isAr
                          ? 'طلب قادم عبر الربط البرمجي (API)'
                          : 'Order submitted via Client API',
                        className:
                          'inline-flex items-center rounded-md border border-cyan-200 bg-cyan-50 dark:border-cyan-400/45 dark:bg-cyan-400/15 px-2 py-0.5 text-[10px] font-mono-num font-extrabold tracking-wider text-cyan-700 dark:text-cyan-300 shrink-0',
                        text: 'API',
                      })
                    : null,
                  el('span', { text: '·' }),
                  el('span', { dir: 'ltr', className: 'font-mono-num', text: formatOrderTimestamp(ord.created_at) }),
                  ord.status === 'completed' || ord.status === 'rejected'
                    ? el('span', {
                        className: `text-[11px] font-semibold ${
                          ord.status === 'rejected'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`,
                        text: `· ${dur.shortText}`,
                      })
                    : null
                ),
                el('span', {
                  className: `rounded-lg border px-2.5 py-0.5 text-[11px] font-bold ${st.badgeCls}`,
                  text: st.text,
                })
              ),
              el(
                'div',
                { className: 'flex items-center justify-between gap-4' },
                el('h3', {
                  className: 'text-sm sm:text-base font-bold text-slate-900 dark:text-white',
                  text: `${lang === 'ar' ? ord.product_name_ar : ord.product_name_en} × ${ord.quantity}`,
                }),
                el('span', {
                  className: 'text-sm sm:text-base font-bold font-mono-num text-[#0284C7] dark:text-[#38BDF8]',
                  text: formatMoney(ord.total_price_usd, currency, rates),
                })
              ),
              inputSummary
                ? el('p', {
                    className: 'text-xs font-mono-num text-slate-500 dark:text-slate-400',
                    text: inputSummary,
                  })
                : null
            );
          })
        )
  );
}

// ==================== ORDER DETAILS VIEW («تفاصيل الطلب») ====================

export function renderOrderDetailsView() {
  const { lang, selectedOrder: ord, currency, settings } = state;
  if (!ord) return renderOrdersView();

  const rates = settings.exchange_rates || { USD: 1 };
  const st = orderStatusMeta(lang, ord.status);
  const productName = lang === 'ar' ? ord.product_name_ar : ord.product_name_en;

  let inputsObj = {};
  try {
    inputsObj = JSON.parse(ord.customer_inputs_json || '{}');
  } catch {
    inputsObj = {};
  }
  const inputEntries = Object.entries(inputsObj);

  const durationInfo = getOrderDurationInfo(ord, lang);
  const responseTimeDisplay = durationInfo.text;

  const extractedReplyText = String(ord.provider_extracted_reply || ord.replay_api || ord.redeemed_code || '').trim();
  const executionText =
    ord.admin_note ||
    extractedReplyText ||
    (ord.status === 'completed'
      ? lang === 'ar'
        ? 'تم التنفيذ بنجاح ✅'
        : 'Executed successfully ✅'
      : st.text);

  return el(
    'div',
    { className: 'max-w-3xl mx-auto space-y-5' },
    // Header: "طلباتي" and below it "تفاصيل الطلب" with "رجوع" button
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el(
        'div',
        {},
        el('p', {
          className: 'text-xs font-semibold text-slate-500 dark:text-slate-400',
          text: t(lang, 'myOrders'),
        }),
        el('h1', {
          className: 'text-xl font-bold text-slate-900 dark:text-white mt-0.5',
          text: t(lang, 'orderDetailsTitle'),
        })
      ),
      el(
        'button',
        {
          type: 'button',
          className:
            'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer',
          onClick: () => navigate('orders'),
        },
        svgIcon(lang === 'ar' ? 'chevron-right' : 'chevron-left', 'w-4 h-4'),
        el('span', { text: t(lang, 'backBtn') })
      )
    ),

    // Main Order Info Card
    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 sm:p-6 space-y-5 shadow-sm',
      },
      // Status Badge + Response Time + Manual Provider Refresh
      el(
        'div',
        {
          className:
            'flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-sky-100 dark:border-slate-800',
        },
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          el(
            'span',
            {
              className: `inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-bold ${st.badgeCls}`,
            },
            ord.status === 'completed' ? svgIcon('check-circle', 'w-4 h-4') : null,
            el('span', { text: st.text })
          ),
          String(ord.source || ord.order_source || '').trim().toLowerCase() === 'api'
            ? el('span', {
                dir: 'ltr',
                title:
                  lang === 'ar'
                    ? 'طلب قادم عبر الربط البرمجي (API)'
                    : 'Order submitted via Client API',
                className:
                  'inline-flex items-center rounded-lg border border-cyan-200 bg-cyan-50 dark:border-cyan-400/45 dark:bg-cyan-400/15 px-2.5 py-1 text-[11px] font-mono-num font-extrabold tracking-wider text-cyan-700 dark:text-cyan-300',
                text: 'API',
              })
            : null,
          ord.provider_normalized_status || ord.provider_status
            ? el('span', {
                dir: 'ltr',
                className:
                  'inline-flex items-center rounded-lg border border-sky-200 dark:border-sky-500/40 bg-sky-50 dark:bg-[#0B0F17] px-2.5 py-1 text-[11px] font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]',
                text: ord.provider_normalized_status || ord.provider_status,
              })
            : null,
          ord.provider_id && (ord.status === 'pending' || ord.status === 'processing')
            ? (() => {
                let isRefreshingOrderStatus = false;
                const refreshBtn = el(
                  'button',
                  {
                    type: 'button',
                    className:
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] disabled:opacity-60 disabled:cursor-not-allowed text-white text-[11px] font-semibold transition-colors cursor-pointer',
                    onClick: async () => {
                      if (isRefreshingOrderStatus) return;
                      isRefreshingOrderStatus = true;
                      refreshBtn.disabled = true;
                      try {
                        const res = await apiFetch(`/api/orders/${ord.id}/check-provider`, { method: 'POST' });
                        const updated = res?.order || ord;
                        const nextOrders = (state.orders || []).map((item) =>
                          Number(item.id) === Number(ord.id) ? updated : item
                        );
                        setState({
                          selectedOrder: updated,
                          orders: nextOrders,
                          ...(res?.user ? { user: res.user } : {}),
                        });
                        if (res?.sync_outcome && !res.sync_outcome.ok && res.sync_outcome.error) {
                          showToast(res.sync_outcome.error, 'error');
                        } else {
                          showToast(
                            lang === 'ar'
                              ? updated.status === 'rejected'
                                ? 'تعذر تنفيذ الطلب لدى المزود وتم استرجاع الرصيد إلى محفظتك تلقائياً'
                                : 'تم تحديث حالة الطلب من المزود'
                              : 'Order status refreshed',
                            updated.status === 'rejected' ? 'error' : 'success'
                          );
                        }
                      } catch (err) {
                        showToast(err.message, 'error');
                      } finally {
                        isRefreshingOrderStatus = false;
                        if (refreshBtn.isConnected) refreshBtn.disabled = false;
                      }
                    },
                  },
                  svgIcon('refresh', 'w-3.5 h-3.5'),
                  el('span', { text: lang === 'ar' ? 'تحديث الحالة' : 'Refresh Status' })
                );
                return refreshBtn;
              })()
            : null
        ),
        el(
          'div',
          { className: 'text-xs text-slate-600 dark:text-slate-300' },
          el('span', { text: `${t(lang, 'responseTimeLabel')}: ` }),
          el('span', {
            className: 'font-mono-num font-bold text-slate-900 dark:text-white',
            text: responseTimeDisplay,
          })
        )
      ),

      // Order Key Details Grid
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm' },
        el(
          'div',
          {},
          el('p', {
            className: 'text-xs text-slate-500 dark:text-slate-400',
            text: t(lang, 'operationNumber'),
          }),
          el('p', {
            className: 'font-mono-num font-bold text-slate-900 dark:text-white mt-0.5',
            text: ord.order_code,
          })
        ),
        el(
          'div',
          {},
          el('p', {
            className: 'text-xs text-slate-500 dark:text-slate-400',
            text: t(lang, 'productLabel'),
          }),
          el('p', {
            className: 'font-bold text-slate-900 dark:text-white mt-0.5',
            text: productName,
          })
        ),
        el(
          'div',
          {},
          el('p', {
            className: 'text-xs text-slate-500 dark:text-slate-400',
            text: t(lang, 'quantityLabel'),
          }),
          el('p', {
            className: 'font-mono-num font-bold text-slate-900 dark:text-white mt-0.5',
            text: String(ord.quantity),
          })
        ),
        el(
          'div',
          {},
          el('p', {
            className: 'text-xs text-slate-500 dark:text-slate-400',
            text: t(lang, 'totalPrice'),
          }),
          el('p', {
            className: 'font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] mt-0.5',
            text: `${formatMoney(ord.total_price_usd, currency, rates)} ($${Number(ord.total_price_usd).toFixed(2)})`,
          })
        ),
        el(
          'div',
          { className: ord.completed_at ? '' : 'sm:col-span-2' },
          el('p', {
            className: 'text-xs text-slate-500 dark:text-slate-400',
            text: t(lang, 'dateLabel'),
          }),
          el('p', {
            dir: 'ltr',
            className: 'font-mono-num font-semibold text-slate-700 dark:text-slate-200 mt-0.5 text-start',
            text: formatOrderTimestamp(ord.created_at),
          })
        ),
        ord.completed_at
          ? el(
              'div',
              {},
              el('p', {
                className: 'text-xs text-slate-500 dark:text-slate-400',
                text:
                  ord.status === 'rejected'
                    ? lang === 'ar'
                      ? 'وقت الرفض / الانتهاء'
                      : 'Rejected At'
                    : lang === 'ar'
                      ? 'وقت الاكتمال'
                      : 'Completed At',
              }),
              el('p', {
                dir: 'ltr',
                className: `font-mono-num font-semibold mt-0.5 text-start ${
                  ord.status === 'rejected'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`,
                text: formatOrderTimestamp(ord.completed_at),
              })
            )
          : null
      ),

      // Submitted Customer Fields (e.g. playerId)
      inputEntries.length > 0
        ? el(
            'div',
            { className: 'pt-4 border-t border-sky-100 dark:border-slate-800 space-y-2' },
            el('p', {
              className: 'text-xs font-bold text-slate-700 dark:text-slate-300',
              text: t(lang, 'customerInputsLabel'),
            }),
            el(
              'div',
              {
                className:
                  'rounded-xl bg-sky-50/70 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs',
              },
              ...inputEntries.map(([k, v]) =>
                el(
                  'div',
                  {},
                  el('span', { className: 'text-slate-500 dark:text-slate-400', text: `${k}: ` }),
                  el('span', {
                    className: 'font-mono-num font-bold text-slate-900 dark:text-white',
                    text: String(v),
                  })
                )
              )
            )
          )
        : null
    ),

    // Detailed Reply Card («الرد / الكود / سبب الرفض»)
    (() => {
      const isRejectedOrd = ord.status === 'rejected';
      const replyCardCls = isRejectedOrd
        ? 'rounded-2xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/75 dark:bg-rose-950/30 p-5 sm:p-6 space-y-4'
        : 'rounded-2xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/75 dark:bg-emerald-950/30 p-5 sm:p-6 space-y-4';
      const headerCls = isRejectedOrd
        ? 'flex items-center gap-2 text-rose-700 dark:text-rose-300'
        : 'flex items-center gap-2 text-emerald-700 dark:text-emerald-300';
      const labelMutedCls = isRejectedOrd
        ? 'text-rose-700/80 dark:text-slate-300'
        : 'text-emerald-700/80 dark:text-slate-300';
      const replyCode = String(
        ord.provider_extracted_reply || ord.replay_api || ord.redeemed_code || ''
      ).trim();

      return el(
        'div',
        { className: replyCardCls },
        el(
          'div',
          { className: headerCls },
          svgIcon(isRejectedOrd ? 'alert' : 'check-circle', 'w-5 h-5'),
          el('h2', {
            className: 'text-base font-bold',
            text: isRejectedOrd
              ? lang === 'ar'
                ? 'سبب الرفض وتفاصيل الاستجابة'
                : 'Rejection Reason & Response Details'
              : t(lang, 'replyCardTitle'),
          })
        ),

        el(
          'div',
          { className: 'grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs' },
          el(
            'div',
            { className: 'sm:col-span-2' },
            el('p', {
              className: labelMutedCls,
              text: isRejectedOrd
                ? lang === 'ar'
                  ? 'تفاصيل الرد / سبب الإلغاء:'
                  : 'Provider Reply / Cancellation Reason:'
                : t(lang, 'executionTextLabel'),
            }),
            el('p', {
              className: 'text-sm font-bold text-slate-900 dark:text-white mt-0.5 whitespace-pre-wrap break-words leading-relaxed',
              text: executionText,
            })
          ),
          el(
            'div',
            {},
            el('p', {
              className: labelMutedCls,
              text: t(lang, 'orderCode'),
            }),
            el('p', {
              className: 'font-mono-num font-bold text-slate-900 dark:text-white mt-0.5',
              text: ord.order_code,
            })
          ),
          el(
            'div',
            {},
            el('p', {
              className: labelMutedCls,
              text: t(lang, 'productLabel'),
            }),
            el('p', {
              className: 'font-bold text-slate-900 dark:text-white mt-0.5',
              text: productName,
            })
          ),
          replyCode && replyCode !== executionText
            ? el(
                'div',
                { className: 'sm:col-span-2' },
                el('p', {
                  className: labelMutedCls,
                  text: isRejectedOrd
                    ? lang === 'ar'
                      ? 'الرد الخام المستخرج من المزود:'
                      : 'Extracted Provider Message:'
                    : t(lang, 'redeemedCodeLabel'),
                }),
                el(
                  'div',
                  { className: 'mt-1.5 flex flex-col sm:flex-row sm:items-start gap-2' },
                  el('pre', {
                    dir: 'ltr',
                    className:
                      `flex-1 px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#0B0F17] border ${isRejectedOrd ? 'border-rose-200 dark:border-rose-800' : 'border-emerald-200 dark:border-emerald-800'} font-mono-num text-xs font-bold text-slate-900 dark:text-white whitespace-pre-wrap break-all leading-relaxed`,
                    text: replyCode,
                  }),
                  el(
                    'button',
                    {
                      type: 'button',
                      className:
                        'inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer shrink-0',
                      onClick: async () => {
                        await navigator.clipboard.writeText(replyCode);
                        showToast(t(lang, 'copied'), 'success');
                      },
                    },
                    svgIcon('copy', 'w-3.5 h-3.5'),
                    el('span', { text: lang === 'ar' ? 'نسخ الكود / الرد' : 'Copy Reply' })
                  )
                )
              )
            : replyCode
              ? el(
                  'div',
                  { className: 'sm:col-span-2 flex justify-end' },
                  el(
                    'button',
                    {
                      type: 'button',
                      className:
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer',
                      onClick: async () => {
                        await navigator.clipboard.writeText(replyCode);
                        showToast(t(lang, 'copied'), 'success');
                      },
                    },
                    svgIcon('copy', 'w-3.5 h-3.5'),
                    el('span', { text: lang === 'ar' ? 'نسخ الرد الكامل' : 'Copy Full Reply' })
                  )
                )
              : null,
          ord.bonus_text
            ? el(
                'div',
                {},
                el('p', {
                  className: labelMutedCls,
                  text: t(lang, 'bonusLabel'),
                }),
                el('p', {
                  className: 'font-bold text-slate-900 dark:text-white mt-0.5',
                  text: ord.bonus_text,
                })
              )
            : null,
          ord.api_order_id
            ? el(
                'div',
                {},
                el('p', {
                  className: labelMutedCls,
                  text: t(lang, 'apiOrderIdLabel'),
                }),
                el('p', {
                  className: 'font-mono-num font-bold text-slate-900 dark:text-white mt-0.5',
                  text: ord.api_order_id,
                })
              )
            : null,
          (() => {
            const rawRespStr = String(ord.provider_raw_response || '').trim();
            const replayApiStr = String(ord.replay_api || '').trim();
            if (!rawRespStr && !replayApiStr) return null;
            let formattedRaw = rawRespStr;
            if (rawRespStr) {
              try {
                formattedRaw = JSON.stringify(JSON.parse(rawRespStr), null, 2);
              } catch {
                formattedRaw = rawRespStr;
              }
            }
            const fullCopyPayload = [replayApiStr ? `replay_api:\n${replayApiStr}` : '', formattedRaw]
              .filter(Boolean)
              .join('\n\n---\n\n');
            return el(
              'details',
              {
                className:
                  'sm:col-span-2 rounded-xl border border-sky-200/80 dark:border-slate-700 bg-white/80 dark:bg-[#0B0F17] p-3',
              },
              el(
                'summary',
                {
                  className:
                    'cursor-pointer text-xs font-bold text-[#0284C7] dark:text-[#38BDF8] select-none flex items-center justify-between gap-2',
                },
                el('span', { text: t(lang, 'fullResponseTitle') }),
                el('span', {
                  className: 'text-[10px] font-mono-num opacity-75',
                  text: lang === 'ar' ? 'اضغط للعرض الكامل' : 'Expand',
                })
              ),
              el(
                'div',
                { className: 'mt-2.5 space-y-2.5' },
                el(
                  'div',
                  { className: 'flex justify-end' },
                  el(
                    'button',
                    {
                      type: 'button',
                      className:
                        'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-semibold cursor-pointer',
                      onClick: async () => {
                        await navigator.clipboard.writeText(fullCopyPayload);
                        showToast(t(lang, 'copied'), 'success');
                      },
                    },
                    svgIcon('copy', 'w-3 h-3'),
                    el('span', { text: t(lang, 'copyFullResponse') })
                  )
                ),
                replayApiStr
                  ? el(
                      'div',
                      { className: 'space-y-1' },
                      el('p', {
                        className: 'text-[10px] font-bold text-slate-500 dark:text-slate-400',
                        text: 'replay_api',
                      }),
                      el('pre', {
                        dir: 'ltr',
                        className:
                          'max-h-56 overflow-auto rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-[#111827] p-2.5 font-mono-num text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 whitespace-pre-wrap break-words',
                        text: replayApiStr,
                      })
                    )
                  : null,
                formattedRaw
                  ? el(
                      'div',
                      { className: 'space-y-1' },
                      el('p', {
                        className: 'text-[10px] font-bold text-slate-500 dark:text-slate-400',
                        text: lang === 'ar' ? 'الاستجابة الكاملة (Raw Response)' : 'Full Raw Response',
                      }),
                      el('pre', {
                        dir: 'ltr',
                        className:
                          'max-h-72 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111827] p-2.5 font-mono-num text-[11px] text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words',
                        text: formattedRaw,
                      })
                    )
                  : null
              )
            );
          })()
        )
      );
    })(),

    // Customer Dispute Card («الاعتراض على الطلب»)
    (() => {
      const existingDispute = (state.userDisputes || []).find((d) => d.order_id === ord.id);
      const reasonInput = el('textarea', {
        rows: 2,
        placeholder:
          lang === 'ar'
            ? 'اكتب سبب الاعتراض أو المشكلة في تنفيذ الطلب ليتم مراجعتها...'
            : 'Describe the issue with this order...',
        className:
          'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
      });

      const dispStatusLabels = {
        pending: lang === 'ar' ? 'قيد المراجعة' : 'Pending Review',
        accepted: lang === 'ar' ? 'اعتراض مقبول' : 'Accepted',
        rejected: lang === 'ar' ? 'اعتراض مرفوض' : 'Rejected',
      };

      return el(
        'div',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 sm:p-6 space-y-3 shadow-sm',
        },
        el(
          'div',
          { className: 'flex items-center justify-between gap-2' },
          el('h2', {
            className: 'text-sm font-bold text-slate-900 dark:text-white',
            text: lang === 'ar' ? 'تقديم / متابعة اعتراض' : 'Order Dispute',
          }),
          existingDispute
            ? el('span', {
                className: `rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                  existingDispute.status === 'accepted'
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : existingDispute.status === 'rejected'
                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                      : 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                }`,
                text: dispStatusLabels[existingDispute.status] || existingDispute.status,
              })
            : null
        ),
        existingDispute
          ? el(
              'div',
              { className: 'space-y-2 text-xs' },
              el('p', {
                className: 'text-slate-600 dark:text-slate-300',
                text: `${lang === 'ar' ? 'سبب الاعتراض:' : 'Reason:'} ${existingDispute.reason}`,
              }),
              existingDispute.admin_reply
                ? el('p', {
                    className: 'rounded-xl bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800 p-3 text-slate-900 dark:text-slate-100 font-semibold',
                    text: `${lang === 'ar' ? 'رد الإدارة:' : 'Admin Reply:'} ${existingDispute.admin_reply}`,
                  })
                : null
            )
          : el(
              'form',
              {
                className: 'space-y-3',
                onSubmit: async (e) => {
                  e.preventDefault();
                  const reason = reasonInput.value.trim();
                  if (!reason) return;
                  try {
                    const res = await apiFetch('/api/disputes', {
                      method: 'POST',
                      body: { order_id: ord.id, reason },
                    });
                    setState({ userDisputes: [res.dispute, ...(state.userDisputes || [])] });
                    showToast(
                      lang === 'ar' ? 'تم إرسال طلب الاعتراض بنجاح' : 'Dispute submitted',
                      'success'
                    );
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              },
              reasonInput,
              el('button', {
                type: 'submit',
                className:
                  'px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer',
                text: lang === 'ar' ? 'إرسال طلب اعتراض' : 'Submit Dispute',
              })
            )
      );
    })()
  );
}

// ==================== RECHARGE VIEW («شحن رصيد / إيداع») ====================

let selectedAutoSamMode = 'invoice';
let lastCreatedAutoDeposit = null;

function parseJsonSafe(str, fallback) {
  if (Array.isArray(str)) return str;
  try {
    const parsed = JSON.parse(str || '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function buildDepositMethodFallbackBox() {
  return el(
    'div',
    {
      className:
        'w-full h-full flex items-center justify-center bg-gradient-to-br from-sky-100 via-sky-50 to-white dark:from-[#0284C7]/25 dark:via-[#111827] dark:to-[#0B0F17] text-[#0284C7] dark:text-[#38BDF8]',
    },
    svgIcon('wallet', 'w-9 h-9 sm:w-10 sm:h-10')
  );
}

function getResolvedDepositMethods(isAr) {
  const { settings, user, depositMethods, paymentMethods } = state;

  const sourceList =
    Array.isArray(depositMethods) && depositMethods.length > 0
      ? depositMethods
      : Array.isArray(paymentMethods)
        ? paymentMethods
        : [];

  // Show ALL methods (both active & inactive) sorted by sort_order; filter only by VIP eligibility if configured
  const dbMethods = sourceList
    .filter((m) => {
      const allowedVips = parseJsonSafe(m.allowed_vip_ids_json, []);
      if (Array.isArray(allowedVips) && allowedVips.length > 0 && user) {
        if (!user.vip_tier_id || !allowedVips.map(Number).includes(Number(user.vip_tier_id))) {
          return false;
        }
      }
      return true;
    })
    .slice()
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || Number(a.id) - Number(b.id));

  const methods =
    dbMethods.length > 0
      ? dbMethods.map((m) => {
          const depositType = String(m.deposit_type || 'manual').toLowerCase() === 'automatic' ? 'automatic' : 'manual';
          const samWalletId = String(m.sam_wallet_id || '').trim();
          let resolvedAddrs = parseJsonSafe(m.addresses_json, []);
          if ((!Array.isArray(resolvedAddrs) || resolvedAddrs.length === 0) && depositType === 'automatic' && samWalletId) {
            resolvedAddrs = [{ label: isAr ? 'معرف المحفظة / الحساب' : 'Wallet Identifier', value: samWalletId }];
          }
          return {
            id: m.id,
            isDynamic: true,
            is_active: Number(m.is_active ?? 1) === 1,
            name_ar: m.name_ar,
            name_en: m.name_en || m.name_ar,
            image_url: String(m.image_url || '').trim(),
            description_ar: String(m.description_ar || '').trim(),
            description_en: String(m.description_en || m.description_ar || '').trim(),
            min_amount_usd: Number(m.min_amount_usd || 1),
            max_amount_usd: Math.max(Number(m.min_amount_usd || 1), Number(m.max_amount_usd || 50000)),
            group_addresses: Boolean(m.group_addresses),
            group_title: m.group_title || '',
            addresses: resolvedAddrs,
            discount_enabled: Boolean(m.discount_enabled),
            discount_percent: Number(m.discount_percent || 0),
            fee_percent: Math.max(0, Math.min(50, Number(m.fee_percent || 0))),
            required_fields: parseJsonSafe(m.required_fields_json, []),
            allowed_currencies: parseJsonSafe(m.allowed_currencies_json, []),
            requires_proof: Boolean(m.requires_proof),
            account_hint: m.account_hint || '',
            deposit_type: depositType,
            currency_code: String(m.currency_code || 'USD').toUpperCase(),
            sam_wallet_id: samWalletId,
            sam_provider: String(m.sam_provider || ''),
            sam_verify_mode: String(m.sam_verify_mode || 'both').toLowerCase(),
          };
        })
      : (Array.isArray(settings.payment_methods) ? settings.payment_methods : []).map((m) => ({
          id: m.id,
          isDynamic: false,
          is_active: true,
          name_ar: m.name_ar,
          name_en: m.name_en,
          image_url: '',
          description_ar: m.account_hint || '',
          description_en: m.account_hint || '',
          min_amount_usd: 1,
          max_amount_usd: 50000,
          group_addresses: false,
          group_title: '',
          addresses: m.account_hint ? [{ label: isAr ? 'بيانات الحساب' : 'Account', value: m.account_hint }] : [],
          discount_enabled: false,
          discount_percent: 0,
          fee_percent: 0,
          required_fields: [],
          allowed_currencies: [],
          requires_proof: false,
          account_hint: m.account_hint || '',
          deposit_type: 'manual',
          currency_code: 'USD',
          sam_wallet_id: '',
          sam_provider: '',
          sam_verify_mode: 'both',
        }));

  const activeOnlyMethods = methods.filter((m) => m.is_active);
  return { methods, activeOnlyMethods };
}

export function renderRechargeView() {
  const { lang } = state;
  const isAr = lang === 'ar';
  const { methods, activeOnlyMethods } = getResolvedDepositMethods(isAr);

  // Store Card Quick Redemption Form
  const storeCardCodeInput = el('input', {
    type: 'text',
    dir: 'ltr',
    required: true,
    placeholder: 'JZF-XXXXXX-XXXX',
    className:
      'flex-1 rounded-xl border border-emerald-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num uppercase text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
  });

  // Build Deposit Methods 3-Column Grid Card (navigates to standalone method page on click, no pre-selection)
  const renderMethodCard = (m) => {
    const titleText = isAr ? m.name_ar : m.name_en;

    const mediaContainer = el('div', {
      className: 'relative w-full aspect-[16/10] overflow-hidden bg-sky-50/70 dark:bg-[#0B0F17]',
    });

    if (m.image_url && isSafeImagePreviewUrl(m.image_url)) {
      const imgNode = el('img', {
        src: m.image_url,
        alt: titleText,
        loading: 'lazy',
        decoding: 'async',
        className: 'w-full h-full object-contain p-1 transition-transform duration-300 group-hover:scale-105',
      });
      imgNode.addEventListener('error', () => {
        if (imgNode.parentNode) {
          imgNode.replaceWith(buildDepositMethodFallbackBox());
        }
      });
      mediaContainer.appendChild(imgNode);
    } else {
      mediaContainer.appendChild(buildDepositMethodFallbackBox());
    }

    // Top-corner Status Badge (متاح / غير متاح)
    mediaContainer.appendChild(
      el('span', {
        className: `absolute top-1.5 start-1.5 z-10 rounded-lg px-2 py-0.5 text-[10px] font-bold shadow-sm backdrop-blur-sm ${
          m.is_active
            ? 'bg-emerald-600/95 text-white'
            : 'bg-rose-600/95 text-white'
        }`,
        text: m.is_active ? (isAr ? 'متاح' : 'Available') : isAr ? 'غير متاح' : 'Unavailable',
      })
    );

    if (m.is_active && ((m.discount_enabled && m.discount_percent > 0) || m.fee_percent > 0)) {
      mediaContainer.appendChild(
        el(
          'div',
          { className: 'absolute top-1.5 end-1.5 z-10 flex flex-col items-end gap-1' },
          m.discount_enabled && m.discount_percent > 0
            ? el('span', {
                className:
                  'rounded-lg bg-emerald-600/95 text-white px-1.5 py-0.5 text-[10px] font-bold font-mono-num shadow-sm',
                text: `+${m.discount_percent}%`,
              })
            : null,
          m.fee_percent > 0
            ? el('span', {
                className:
                  'rounded-lg bg-amber-500/95 text-white px-1.5 py-0.5 text-[10px] font-bold font-mono-num shadow-sm',
                text: isAr ? `عمولة -${m.fee_percent}%` : `Fee -${m.fee_percent}%`,
              })
            : null
        )
      );
    }

    return el(
      'button',
      {
        type: 'button',
        className: `group relative flex flex-col overflow-hidden rounded-2xl border text-center transition-all ${
          !m.is_active
            ? 'opacity-60 grayscale-[35%] border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] cursor-not-allowed'
            : 'border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:border-[#0EA5E9] dark:hover:border-[#38BDF8] hover:shadow-md cursor-pointer'
        }`,
        onClick: () => {
          if (!m.is_active) {
            showToast(
              isAr ? 'وسيلة الإيداع غير متاحة حالياً' : 'Deposit method is currently unavailable',
              'error'
            );
            return;
          }
          lastCreatedAutoDeposit = null;
          selectedAutoSamMode = 'invoice';
          navigate('recharge-method', { depositMethodKey: String(m.id) });
        },
      },
      mediaContainer,
      el(
        'div',
        {
          className:
            'w-full px-2 py-2 sm:px-3 sm:py-2.5 flex items-center justify-center gap-1.5 bg-white dark:bg-[#111827] border-t border-sky-100 dark:border-slate-800',
        },
        el('span', {
          className:
            'text-[11px] sm:text-xs font-bold text-slate-900 dark:text-white line-clamp-1',
          text: titleText,
        })
      )
    );
  };

  return el(
    'div',
    { className: 'max-w-4xl mx-auto space-y-6' },
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3' },
      el(
        'div',
        {},
        el('h1', {
          className: 'text-xl font-bold text-slate-900 dark:text-white',
          text: t(lang, 'rechargeTitle'),
        }),
        el('p', {
          className: 'text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1',
          text: t(lang, 'rechargeSubtitle'),
        })
      ),
      el('button', {
        type: 'button',
        className:
          'px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap',
        text: t(lang, 'wallet'),
        onClick: () => navigate('wallet'),
      })
    ),

    // Store Card Redemption Card
    el(
      'form',
      {
        className:
          'rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/75 dark:bg-emerald-950/30 p-5 space-y-3',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            const res = await apiFetch('/api/wallet/redeem-card', {
              method: 'POST',
              body: { card_code: storeCardCodeInput.value.trim() },
            });
            setState({ user: res.user });
            showToast(
              isAr
                ? `تم شحن $${Number(res.amount_usd).toFixed(2)} إلى محفظتك بنجاح`
                : `Redeemed $${Number(res.amount_usd).toFixed(2)} successfully`,
              'success'
            );
            await navigate('wallet');
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      },
      el(
        'div',
        { className: 'flex items-center gap-2 text-emerald-700 dark:text-emerald-300' },
        svgIcon('gift', 'w-5 h-5'),
        el('h2', { className: 'text-sm font-bold', text: t(lang, 'redeemCardTitle') })
      ),
      el(
        'div',
        { className: 'flex flex-col sm:flex-row gap-2.5' },
        storeCardCodeInput,
        el('button', {
          type: 'submit',
          className:
            'px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
          text: t(lang, 'redeemCardBtn'),
        })
      )
    ),

    // 3-Column Deposit Methods Grid Section (no pre-selected method, no inline/dropdown form)
    el(
      'section',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 sm:p-5 space-y-4 shadow-sm',
      },
      el(
        'div',
        { className: 'flex items-center justify-between gap-2' },
        el(
          'div',
          { className: 'flex items-center gap-2' },
          svgIcon('credit-card', 'w-5 h-5 text-[#0284C7] dark:text-[#38BDF8]'),
          el('h2', {
            className: 'text-base font-bold text-slate-900 dark:text-white',
            text: isAr ? 'اختر وسيلة الإيداع' : 'Choose Deposit Method',
          })
        ),
        el('span', {
          className: 'text-xs font-mono-num text-slate-500 dark:text-slate-400',
          text: isAr ? `${activeOnlyMethods.length} / ${methods.length} متاح` : `${activeOnlyMethods.length} / ${methods.length} available`,
        })
      ),
      methods.length === 0
        ? el('p', {
            className: 'text-xs text-slate-500 dark:text-slate-400 py-6 text-center',
            text: isAr ? 'لا توجد وسائل إيداع مضافة حالياً.' : 'No deposit methods configured yet.',
          })
        : el(
            'div',
            { className: 'grid grid-cols-3 sm:grid-cols-4 gap-2.5 sm:gap-4' },
            ...methods.map(renderMethodCard)
          ),
      methods.length > 0 && activeOnlyMethods.length === 0
        ? el('div', {
            className:
              'rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 text-center text-xs font-semibold text-amber-700 dark:text-amber-300',
            text: isAr
              ? 'لا توجد وسيلة إيداع متاحة حالياً. يمكنك استخدام كود بطاقة المتجر أعلاه أو المحاولة لاحقاً.'
              : 'No deposit methods are currently available. Please redeem a store card or try again later.',
          })
        : null
    )
  );
}

export function renderRechargeMethodView() {
  const { lang, settings, selectedDepositMethodKey } = state;
  const isAr = lang === 'ar';
  const { activeOnlyMethods } = getResolvedDepositMethods(isAr);

  const activeMethod =
    selectedDepositMethodKey !== null && selectedDepositMethodKey !== undefined
      ? activeOnlyMethods.find((m) => String(m.id) === String(selectedDepositMethodKey)) || null
      : null;

  if (!activeMethod) {
    return el(
      'div',
      { className: 'max-w-3xl mx-auto space-y-5' },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-3' },
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap',
            onClick: () => navigate('recharge'),
          },
          svgIcon(isAr ? 'chevron-right' : 'chevron-left', 'w-4 h-4'),
          el('span', { text: isAr ? 'العودة إلى طرق الإيداع' : 'Back to Deposit Methods' })
        )
      ),
      el(
        'div',
        {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-8 text-center space-y-4 shadow-sm',
        },
        el('p', {
          className: 'text-sm font-semibold text-slate-600 dark:text-slate-300',
          text: isAr
            ? 'يرجى اختيار وسيلة إيداع من صفحة شحن الرصيد أولاً.'
            : 'Please select a deposit method from the recharge page first.',
        }),
        el('button', {
          type: 'button',
          className:
            'px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shadow-sm',
          text: isAr ? 'استعراض طرق الإيداع' : 'Browse Deposit Methods',
          onClick: () => navigate('recharge'),
        })
      )
    );
  }

  const isAutoMethod = activeMethod.deposit_type === 'automatic';
  const samVerifyMode = activeMethod.sam_verify_mode || 'both';
  const effectiveSamMode = !isAutoMethod
    ? 'manual'
    : samVerifyMode === 'invoice'
      ? 'invoice'
      : samVerifyMode === 'transaction'
        ? 'transaction'
        : selectedAutoSamMode === 'transaction'
          ? 'transaction'
          : 'invoice';

  const depCurrency = activeMethod.currency_code || 'USD';
  const depCurMeta = getCurrencyMeta(depCurrency);
  const depRate =
    depCurrency === 'USD'
      ? 1
      : Number(settings?.exchange_rates?.[depCurrency] || depCurMeta?.rate_per_usd || 1) || 1;
  const depDecimals =
    depCurrency === 'USD'
      ? 4
      : Math.max(0, Math.min(4, Number(depCurMeta?.decimals ?? 2)));
  const minLocal =
    depCurrency === 'USD'
      ? roundDecimal(parseDecimal(activeMethod.min_amount_usd || 1), 4)
      : roundDecimal(parseDecimal(activeMethod.min_amount_usd || 1) * depRate, depDecimals);
  const maxLocal =
    depCurrency === 'USD'
      ? roundDecimal(parseDecimal(activeMethod.max_amount_usd || 50000), 4)
      : roundDecimal(parseDecimal(activeMethod.max_amount_usd || 50000) * depRate, depDecimals);

  const amountInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    dir: 'ltr',
    autocomplete: 'off',
    required: true,
    placeholder: String(depCurrency === 'USD' ? Math.max(5.6, minLocal) : minLocal),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
  });

  const usdEquivalentEl = el('p', {
    className: 'text-[11px] font-mono-num font-semibold text-[#0284C7] dark:text-[#38BDF8]',
  });
  const discountPreviewEl = el('div', {
    className: 'hidden rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] p-2.5 space-y-1 text-[11px] font-mono-num',
  });
  const updateDiscountPreview = () => {
    const localVal = roundDecimal(parseDecimal(amountInput.value || ''), 4);
    const usdVal = roundDecimal(depCurrency === 'USD' ? localVal : localVal / depRate, 4);
    if (depCurrency !== 'USD' && localVal > 0) {
      usdEquivalentEl.textContent = isAr
        ? `المعادل بالدولار: ≈ ${formatUsdPrecise(usdVal)}`
        : `Equivalent: ≈ ${formatUsdPrecise(usdVal)}`;
    } else {
      usdEquivalentEl.textContent = '';
    }

    const feePct = Math.max(0, Math.min(50, roundDecimal(parseDecimal(activeMethod.fee_percent || 0), 4)));
    const discPct = roundDecimal(parseDecimal(activeMethod.discount_percent || 0), 4);
    const hasBonus = Boolean(activeMethod.discount_enabled) && discPct > 0;
    if (usdVal > 0 && (feePct > 0 || hasBonus)) {
      const feeUsd = roundDecimal((usdVal * feePct) / 100, 4);
      const netAfterFeeUsd = Math.max(0, roundDecimal(usdVal - feeUsd, 4));
      const bonusUsd = hasBonus ? roundDecimal((netAfterFeeUsd * discPct) / 100, 4) : 0;
      const finalCreditUsd = roundDecimal(netAfterFeeUsd + bonusUsd, 4);

      discountPreviewEl.replaceChildren(
        el('p', {
          className: 'text-slate-700 dark:text-slate-200 font-semibold',
          text: `${isAr ? 'المبلغ المرسل:' : 'Gross Amount:'} ${formatUsdPrecise(usdVal)}`,
        }),
        feePct > 0
          ? el('p', {
              className: 'text-amber-700 dark:text-amber-300 font-bold',
              text: `${isAr ? `العمولة المخصومة (-${feePct}%):` : `Deducted Fee (-${feePct}%):`} -${formatUsdPrecise(feeUsd)}`,
            })
          : null,
        hasBonus
          ? el('p', {
              className: 'text-emerald-600 dark:text-emerald-400 font-semibold',
              text: `${isAr ? `مكافأة بونص (+${discPct}%):` : `Bonus (+${discPct}%):`} +${formatUsdPrecise(bonusUsd)}`,
            })
          : null,
        el('p', {
          className: 'text-emerald-700 dark:text-emerald-300 font-bold pt-1 border-t border-sky-200 dark:border-slate-800',
          text: `${isAr ? 'صافي الرصيد المضاف للمحفظة:' : 'Net Wallet Credit:'} ${formatUsdPrecise(finalCreditUsd)}`,
        })
      );
      discountPreviewEl.classList.remove('hidden');
    } else {
      discountPreviewEl.replaceChildren();
      discountPreviewEl.classList.add('hidden');
    }
  };
  amountInput.addEventListener('input', updateDiscountPreview);

  const isRefRequired = !isAutoMethod || effectiveSamMode === 'transaction';
  const refInput = el('input', {
    type: 'text',
    required: isRefRequired,
    placeholder: isAutoMethod && effectiveSamMode === 'transaction'
      ? isAr ? 'أدخل رقم العملية من تطبيق المحفظة للتحقق الفوري' : 'Enter wallet transaction reference ID'
      : isAr ? 'أدخل رقم الحوالة أو المرجع' : 'Transaction / Reference ID',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
  });

  const noteInput = el('input', {
    type: 'text',
    placeholder: isAr ? 'اسم المحول أو ملاحظة إضافية' : 'Sender name or note',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
  });

  const customFieldInputs = {};
  const customImageUrls = {};
  const customImageUploading = {};
  const dynamicFields = Array.isArray(activeMethod.required_fields) ? activeMethod.required_fields : [];

  let uploadedProofUrl = '';
  let pendingProofImage = null;
  const proofStatusEl = el('span', { className: 'text-xs text-slate-500 dark:text-slate-300' });
  const proofPreviewImg = el('img', {
    loading: 'lazy',
    decoding: 'async',
    className: 'hidden w-20 h-20 rounded-xl object-cover border border-sky-200 dark:border-slate-700',
    alt: 'Proof',
  });
  const proofRemoveBtn = el('button', {
    type: 'button',
    className:
      'hidden px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 text-[11px] font-semibold text-rose-700 dark:text-rose-400 cursor-pointer whitespace-nowrap',
    text: isAr ? 'إزالة' : 'Remove',
    onClick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (pendingProofImage?.previewUrl) {
        URL.revokeObjectURL(pendingProofImage.previewUrl);
      }
      pendingProofImage = null;
      uploadedProofUrl = '';
      proofFileInput.value = '';
      proofPreviewImg.src = '';
      proofPreviewImg.classList.add('hidden');
      proofRemoveBtn.classList.add('hidden');
      proofStatusEl.textContent = '';
    },
  });
  const proofFileInput = el('input', {
    type: 'file',
    accept: 'image/*',
    className: 'hidden',
    onChange: async (e) => {
      e.stopPropagation();
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageToWebp(file, { mode: 'slider' });
        if (pendingProofImage?.previewUrl) {
          URL.revokeObjectURL(pendingProofImage.previewUrl);
        }
        pendingProofImage = compressed;
        if (isSafeImagePreviewUrl(compressed.previewUrl)) {
          proofPreviewImg.src = compressed.previewUrl;
          proofPreviewImg.classList.remove('hidden');
          proofRemoveBtn.classList.remove('hidden');
        }
        proofStatusEl.textContent = isAr ? compressed.summaryAr : compressed.summaryEn;
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        proofFileInput.value = '';
      }
    },
  });

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!activeMethod || !activeMethod.is_active) {
      showToast(isAr ? 'وسيلة الإيداع غير متاحة حالياً' : 'Deposit method is currently unavailable', 'error');
      return;
    }

    const localAmt = roundDecimal(parseDecimal(amountInput.value || ''), 4);
    const amt = depCurrency === 'USD' ? localAmt : roundDecimal(localAmt / depRate, 4);
    const minUsdLimit = parseDecimal(activeMethod.min_amount_usd || 0.01);
    const maxUsdLimit = parseDecimal(activeMethod.max_amount_usd || 50000);
    if (!Number.isFinite(localAmt) || localAmt <= 0 || amt < minUsdLimit * 0.999 || amt > maxUsdLimit * 1.001) {
      showToast(
        isAr
          ? `المبلغ يجب أن يكون بين ${minLocal} و ${maxLocal} ${depCurrency}`
          : `Amount must be between ${minLocal} and ${maxLocal} ${depCurrency}`,
        'error'
      );
      return;
    }

    if (Object.values(customImageUploading).some(Boolean)) {
      showToast(isAr ? 'يرجى انتظار اكتمال رفع الصور...' : 'Please wait for image uploads to finish', 'error');
      return;
    }

    if (!isAutoMethod && activeMethod.requires_proof && !pendingProofImage && !uploadedProofUrl) {
      showToast(isAr ? 'يرجى إرفاق صورة إثبات التحويل أولاً' : 'Please upload transfer proof image', 'error');
      return;
    }

    const customFieldsPayload = {};
    if (!(isAutoMethod && effectiveSamMode === 'invoice')) {
      for (const f of dynamicFields) {
        const k = f.key || f.label;
        const fLabel = f.label || k;
        const fType = String(f.type || 'text').toLowerCase();
        const val = fType === 'image'
          ? String(customImageUrls[k] || '').trim()
          : String(customFieldInputs[k]?.value || '').trim();
        if (f.required !== false && !val) {
          showToast(isAr ? `يرجى تعبئة الحقل: ${fLabel}` : `Required field: ${fLabel}`, 'error');
          return;
        }
        if (val) customFieldsPayload[fLabel] = val;
      }
    }

    try {
      let finalProofUrl = uploadedProofUrl;
      if (!isAutoMethod && pendingProofImage) {
        finalProofUrl = await uploadCompressedImageData(pendingProofImage, { silent: true });
        if (pendingProofImage.previewUrl) {
          URL.revokeObjectURL(pendingProofImage.previewUrl);
        }
        pendingProofImage = null;
        uploadedProofUrl = finalProofUrl;
      }
      const reqBody = {
        amount_usd: amt,
        local_amount: localAmt,
        originalAmount: localAmt,
        currency_code: depCurrency,
        deposit_method_id: activeMethod.isDynamic ? Number(activeMethod.id) : 0,
        payment_method_id: activeMethod.isDynamic ? Number(activeMethod.id) : 0,
        payment_method: isAr ? activeMethod.name_ar : activeMethod.name_en,
        reference_code: refInput.value.trim(),
        note: noteInput.value.trim(),
        proof_url: finalProofUrl,
        custom_fields: customFieldsPayload,
      };
      if (isAutoMethod) {
        reqBody.sam_mode = effectiveSamMode;
      }
      const res = await apiFetch('/api/deposits', {
        method: 'POST',
        body: reqBody,
      });

      const [depRes, txRes] = await Promise.all([
        apiFetch('/api/deposits', { silent: true }).catch(() => null),
        apiFetch('/api/wallet/transactions', { silent: true }).catch(() => null),
      ]);

      if (res?.verified || res?.deposit?.status === 'approved') {
        lastCreatedAutoDeposit = null;
        showToast(
          isAr ? 'تم التحقق من الحوالة وإضافة الرصيد لمحفظتك فوراً ✅' : 'Transfer verified & credited! ✅',
          'success'
        );
      } else if (res?.sam_invoice?.payUrl || res?.deposit?.sam_pay_url || res?.deposit?.sam_invoice_id) {
        lastCreatedAutoDeposit = {
          deposit: res.deposit,
          sam_invoice: res.sam_invoice || {
            invoiceId: res.deposit?.sam_invoice_id || '',
            payUrl: res.deposit?.sam_pay_url || '',
            status: res.deposit?.sam_status || 'pending',
          },
          methodId: activeMethod.id,
        };
        showToast(
          isAr ? 'تم إنشاء فاتورة الدفع التلقائي — افتح الرابط ثم اضغط تحقق' : 'Payment invoice created — open link then verify',
          'success'
        );
      } else {
        lastCreatedAutoDeposit = null;
        showToast(t(lang, 'rechargeSuccess'), 'success');
      }

      setState({
        user: res?.user || state.user,
        userDeposits: depRes?.deposits || (res?.deposit ? [res.deposit, ...(state.userDeposits || [])] : state.userDeposits),
        transactions: txRes?.transactions || state.transactions,
        walletSummary: txRes?.summary || state.walletSummary,
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const methodTitle = isAr ? activeMethod.name_ar : activeMethod.name_en;
  const instructions = isAr ? activeMethod.description_ar : activeMethod.description_en;

  let pendingInvoiceSection = null;
  if (
    lastCreatedAutoDeposit &&
    String(lastCreatedAutoDeposit.methodId) === String(activeMethod.id) &&
    lastCreatedAutoDeposit.deposit?.status === 'pending'
  ) {
    const pendingDep = lastCreatedAutoDeposit.deposit;
    const samInv = lastCreatedAutoDeposit.sam_invoice || {};
    const payUrl = samInv.payUrl || pendingDep.sam_pay_url || '';
    const invId = samInv.invoiceId || pendingDep.sam_invoice_id || '';
    const verifyRefInput = el('input', {
      type: 'text',
      dir: 'ltr',
      placeholder: isAr ? 'أدخل رقم العملية بعد إتمام الدفع...' : 'Enter transaction reference after paying...',
      className:
        'flex-1 min-w-[200px] rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
    });
    const verifyNowBtn = el('button', {
      type: 'button',
      className:
        'px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-60',
      text: isAr ? 'تحقق من الدفع الآن وإضافة الرصيد' : 'Verify Payment & Credit Balance',
      onClick: async () => {
        const txRef = verifyRefInput.value.trim();
        if (!txRef) {
          showToast(isAr ? 'يرجى إدخال رقم العملية / المرجع' : 'Please enter transaction reference', 'error');
          verifyRefInput.focus();
          return;
        }
        verifyNowBtn.disabled = true;
        try {
          const res = await apiFetch(`/api/deposits/${pendingDep.id}/verify`, {
            method: 'POST',
            body: { transactionRef: txRef },
          });
          lastCreatedAutoDeposit = null;
          const [depRes, txRes] = await Promise.all([
            apiFetch('/api/deposits', { silent: true }).catch(() => null),
            apiFetch('/api/wallet/transactions', { silent: true }).catch(() => null),
          ]);
          setState({
            user: res?.user || state.user,
            userDeposits: depRes?.deposits || state.userDeposits,
            transactions: txRes?.transactions || state.transactions,
            walletSummary: txRes?.summary || state.walletSummary,
          });
          showToast(
            isAr ? 'تم تأكيد الدفع وإضافة الرصيد إلى محفظتك فوراً ✅' : 'Payment verified & balance credited ✅',
            'success'
          );
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          verifyNowBtn.disabled = false;
        }
      },
    });

    const checkInvoiceStatusBtn = invId
      ? el('button', {
          type: 'button',
          className:
            'px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-bold text-[#0284C7] dark:text-[#38BDF8] hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-60',
          text: isAr ? 'تحديث حالة الفاتورة' : 'Check Invoice Status',
          onClick: async () => {
            checkInvoiceStatusBtn.disabled = true;
            try {
              const res = await apiFetch(`/api/deposits/${pendingDep.id}/check-invoice`, {
                method: 'POST',
              });
              const isPaid = Boolean(res?.paid || res?.verified || res?.deposit?.status === 'approved');
              const isExpired = Boolean(res?.expired || res?.deposit?.status === 'rejected');
              if (isPaid || isExpired) {
                lastCreatedAutoDeposit = null;
                const [depRes, txRes] = await Promise.all([
                  apiFetch('/api/deposits', { silent: true }).catch(() => null),
                  apiFetch('/api/wallet/transactions', { silent: true }).catch(() => null),
                ]);
                setState({
                  user: res?.user || state.user,
                  userDeposits: depRes?.deposits || state.userDeposits,
                  transactions: txRes?.transactions || state.transactions,
                  walletSummary: txRes?.summary || state.walletSummary,
                });
              }
              if (isPaid) {
                showToast(
                  isAr ? 'تم تأكيد الدفع وإضافة الرصيد إلى محفظتك فوراً ✅' : 'Payment confirmed & credited ✅',
                  'success'
                );
              } else if (isExpired) {
                showToast(
                  isAr ? 'انتهت صلاحية الفاتورة' : 'Invoice expired',
                  'error'
                );
              } else {
                showToast(
                  isAr ? 'الفاتورة لا تزال بانتظار الدفع' : 'Invoice still awaiting payment',
                  'info'
                );
              }
            } catch (err) {
              showToast(err.message, 'error');
            } finally {
              checkInvoiceStatusBtn.disabled = false;
            }
          },
        })
      : null;

    pendingInvoiceSection = el(
      'div',
      {
        className:
          'rounded-2xl border-2 border-[#0EA5E9] dark:border-sky-500/50 bg-white dark:bg-[#111827] p-5 space-y-4 shadow-sm',
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        el('div', {},
          el('h3', {
            className: 'text-sm font-bold text-slate-900 dark:text-sky-100',
            text: isAr ? 'فاتورة الدفع التلقائي جاهزة' : 'Automatic Payment Invoice Ready',
          }),
          invId
            ? el('p', {
                dir: 'ltr',
                className: 'text-xs font-mono-num text-[#0284C7] dark:text-[#38BDF8] mt-0.5',
                text: `Invoice: ${invId} · ${pendingDep.local_amount || pendingDep.amount_usd} ${pendingDep.deposit_currency || 'USD'}`,
              })
            : null
        ),
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          payUrl && isSafeHref(payUrl, false)
            ? el('a', {
                href: payUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                className:
                  'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold shadow-xs whitespace-nowrap',
                text: isAr ? 'فتح رابط الدفع ↗' : 'Open Payment Link ↗',
              })
            : null,
          checkInvoiceStatusBtn
        )
      ),
      el(
        'div',
        { className: 'flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5' },
        verifyRefInput,
        verifyNowBtn
      )
    );
  }

  return el(
    'div',
    { className: 'max-w-3xl mx-auto space-y-6' },
    // Top Header with clear Back to Deposit Methods / Recharge button
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3' },
      el(
        'div',
        {},
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400',
          text: t(lang, 'rechargeTitle'),
        }),
        el('h1', {
          className: 'text-xl font-bold text-slate-900 dark:text-white mt-0.5',
          text: methodTitle,
        })
      ),
      el(
        'div',
        { className: 'flex items-center gap-2' },
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap',
            onClick: () => navigate('recharge'),
          },
          svgIcon(isAr ? 'chevron-right' : 'chevron-left', 'w-4 h-4'),
          el('span', { text: isAr ? 'العودة لطرق الإيداع' : 'Back to Methods' })
        ),
        el('button', {
          type: 'button',
          className:
            'px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap',
          text: t(lang, 'wallet'),
          onClick: () => navigate('wallet'),
        })
      )
    ),

    el(
      'form',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 sm:p-6 space-y-4 shadow-sm',
        onSubmit: handleSubmit,
      },
      // Selected Method Summary Header
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-sky-100 dark:border-slate-800' },
        el(
          'div',
          { className: 'flex items-center gap-3 min-w-0' },
          el(
            'div',
            { className: 'w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17]' },
            activeMethod.image_url && isSafeImagePreviewUrl(activeMethod.image_url)
              ? el('img', {
                  src: activeMethod.image_url,
                  alt: methodTitle,
                  className: 'w-full h-full object-contain p-0.5',
                })
              : buildDepositMethodFallbackBox()
          ),
          el(
            'div',
            { className: 'min-w-0' },
            el('div', { className: 'flex items-center gap-2' },
              el('h3', { className: 'text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate', text: methodTitle }),
              el('span', {
                className: 'rounded-lg bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300',
                text: isAr ? 'متاح' : 'Available',
              }),
              isAutoMethod
                ? el('span', {
                    className: 'rounded-lg bg-sky-50 dark:bg-sky-950/60 px-2 py-0.5 text-[10px] font-bold text-[#0284C7] dark:text-[#38BDF8]',
                    text: isAr ? 'شحن تلقائي ⚡' : 'Auto ⚡',
                  })
                : null
            ),
            el('p', {
              className: 'text-[11px] font-mono-num text-slate-500 dark:text-slate-400 mt-0.5',
              text: `${isAr ? 'الحد المسموح:' : 'Limits:'} ${minLocal} – ${maxLocal} ${depCurrency}${
                depCurrency !== 'USD' ? ` ($${activeMethod.min_amount_usd} – $${activeMethod.max_amount_usd})` : ''
              }`,
            })
          )
        ),
        el(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          activeMethod.discount_enabled && activeMethod.discount_percent > 0
            ? el('span', {
                className: 'rounded-xl bg-emerald-50 dark:bg-emerald-950/70 px-3 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-300',
                text: `${isAr ? 'بونص إضافي' : 'Bonus'} +${activeMethod.discount_percent}%`,
              })
            : null,
          Number(activeMethod.fee_percent || 0) > 0
            ? el('span', {
                className: 'rounded-xl bg-amber-50 dark:bg-amber-950/70 px-3 py-1 text-xs font-bold text-amber-700 dark:text-amber-300',
                text: isAr ? `عمولة إيداع: ${activeMethod.fee_percent}%` : `Deposit Fee: ${activeMethod.fee_percent}%`,
              })
            : null
        )
      ),

      isAutoMethod && samVerifyMode === 'both'
        ? el(
            'div',
            { className: 'flex flex-wrap gap-2 rounded-xl bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800 p-1.5' },
            el('button', {
              type: 'button',
              className: `flex-1 px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                effectiveSamMode === 'invoice'
                  ? 'bg-[#0284C7] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-sky-100 dark:hover:bg-slate-800'
              }`,
              text: isAr ? 'إنشاء رابط دفع تلقائي (فاتورة)' : 'Create Payment Link (Invoice)',
              onClick: () => {
                selectedAutoSamMode = 'invoice';
                setState({});
              },
            }),
            el('button', {
              type: 'button',
              className: `flex-1 px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                effectiveSamMode === 'transaction'
                  ? 'bg-[#0284C7] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-sky-100 dark:hover:bg-slate-800'
              }`,
              text: isAr ? 'التحقق برقم العملية (بعد التحويل)' : 'Verify by Transaction Ref',
              onClick: () => {
                selectedAutoSamMode = 'transaction';
                setState({});
              },
            })
          )
        : null,

      // Admin Custom Instructions
      instructions
        ? el(
            'div',
            {
              className:
                'rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50 dark:bg-[#0B0F17] p-3.5 text-xs text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line',
            },
            el('p', {
              className: 'font-bold mb-1 text-[#0284C7] dark:text-[#38BDF8]',
              text: isAr ? 'تعليمات التحويل:' : 'Transfer Instructions:',
            }),
            el('p', { text: instructions })
          )
        : null,

      Number(activeMethod.fee_percent || 0) > 0
        ? el(
            'div',
            {
              className:
                'rounded-xl border border-amber-200 dark:border-amber-600/50 bg-amber-50 dark:bg-amber-950/35 p-3.5 text-xs font-bold text-amber-800 dark:text-amber-200 leading-relaxed',
            },
            el('p', {
              className: 'font-bold',
              text: isAr
                ? `تنبيه هام: يتم خصم عمولة إيداع بنسبة ${activeMethod.fee_percent}% من المبلغ المرسل، وسيُضاف صافي المبلغ تلقائياً إلى محفظتك.`
                : `Important Notice: A ${activeMethod.fee_percent}% deposit commission is deducted from the sent amount; net credit goes to your wallet.`,
            })
          )
        : null,

      // Transfer Addresses + Copy
      (activeMethod.addresses?.length > 0 || activeMethod.allowed_currencies?.length > 0)
        ? el(
            'div',
            {
              className:
                'rounded-xl bg-sky-50/70 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800 p-3.5 space-y-2',
            },
            el('p', {
              className: 'text-[11px] font-semibold text-slate-600 dark:text-slate-300',
              text:
                activeMethod.group_addresses && activeMethod.group_title
                  ? activeMethod.group_title
                  : isAr
                    ? 'عناوين التحويل المعتمدة:'
                    : 'Transfer details:',
            }),
            ...(activeMethod.addresses || []).map((addr) =>
              el(
                'div',
                { className: 'flex items-center justify-between gap-2 text-xs bg-white dark:bg-[#111827] rounded-lg px-3 py-2 border border-sky-200 dark:border-slate-800' },
                el('span', { className: 'text-slate-600 dark:text-slate-300 font-semibold', text: addr.label || '' }),
                el(
                  'div',
                  { className: 'flex items-center gap-2 min-w-0' },
                  el('code', {
                    dir: 'ltr',
                    className: 'font-mono-num font-bold text-slate-900 dark:text-white break-all',
                    text: addr.value || '',
                  }),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'text-[#0284C7] dark:text-[#38BDF8] hover:underline text-[11px] font-semibold cursor-pointer shrink-0 whitespace-nowrap',
                      text: isAr ? 'نسخ' : 'Copy',
                      onClick: async () => {
                        await navigator.clipboard.writeText(addr.value || '');
                        showToast(t(lang, 'copied'), 'success');
                      },
                    }
                  )
                )
              )
            ),
            activeMethod.allowed_currencies?.length > 0
              ? el('p', {
                  className: 'text-[11px] text-slate-500 dark:text-slate-400',
                  text: `${isAr ? 'العملات المدعومة:' : 'Supported currencies:'} ${activeMethod.allowed_currencies.join(', ')}`,
                })
              : null
          )
        : null,

      // Amount & Reference Inputs
      el(
        'div',
        { className: `grid grid-cols-1 ${isAutoMethod && effectiveSamMode === 'invoice' ? '' : 'sm:grid-cols-2'} gap-4` },
        el(
          'div',
          { className: 'space-y-1.5' },
          el('label', {
            className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
            text: `${isAr ? `المبلغ بعملة ${depCurrency}` : `Amount (${depCurrency})`} (${minLocal} – ${maxLocal})`,
          }),
          amountInput,
          usdEquivalentEl,
          discountPreviewEl
        ),
        isAutoMethod && effectiveSamMode === 'invoice'
          ? null
          : el(
              'div',
              { className: 'space-y-1.5' },
              el('label', {
                className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                text: isAutoMethod
                  ? isAr ? 'رقم العملية للتحقق الفوري *' : 'Transaction Reference ID *'
                  : t(lang, 'referenceCode'),
              }),
              refInput
            )
      ),

      // Dynamic Custom Fields (text, number, textarea, image with R2 upload)
      dynamicFields.length > 0 && !(isAutoMethod && effectiveSamMode === 'invoice')
        ? el(
            'div',
            { className: 'grid grid-cols-1 sm:grid-cols-2 gap-4' },
            ...dynamicFields.map((f) => {
              const key = f.key || f.label;
              const fLabel = f.label || key;
              const fType = String(f.type || 'text').toLowerCase();
              const isReq = f.required !== false;

              if (fType === 'image') {
                const fieldStatusEl = el('span', { className: 'text-[11px] text-slate-500 dark:text-slate-300' });
                const fieldPreview = el('img', {
                  loading: 'lazy',
                  decoding: 'async',
                  className: 'hidden w-20 h-20 rounded-xl object-cover border border-sky-200 dark:border-slate-700',
                  alt: fLabel,
                });
                const fieldRemoveBtn = el('button', {
                  type: 'button',
                  className:
                    'hidden px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 text-[11px] font-semibold text-rose-700 dark:text-rose-400 cursor-pointer whitespace-nowrap',
                  text: isAr ? 'إزالة' : 'Remove',
                  onClick: () => {
                    customImageUrls[key] = '';
                    fieldPreview.src = '';
                    fieldPreview.classList.add('hidden');
                    fieldRemoveBtn.classList.add('hidden');
                    fieldStatusEl.textContent = '';
                  },
                });
                const fieldFileInput = el('input', {
                  type: 'file',
                  accept: 'image/*',
                  className: 'hidden',
                  onChange: async (ev) => {
                    const file = ev.target.files?.[0];
                    if (!file) return;
                    customImageUploading[key] = true;
                    fieldStatusEl.textContent = isAr ? 'جاري ضغط ورفع الصورة...' : 'Compressing & uploading...';
                    try {
                      const compressed = await compressImageToWebp(file, { mode: 'slider' });
                      const url = await uploadCompressedImageData(compressed, { silent: true });
                      if (compressed.previewUrl) URL.revokeObjectURL(compressed.previewUrl);
                      customImageUrls[key] = url;
                      if (isSafeImagePreviewUrl(url)) {
                        fieldPreview.src = url;
                        fieldPreview.classList.remove('hidden');
                        fieldRemoveBtn.classList.remove('hidden');
                      }
                      fieldStatusEl.textContent = isAr ? 'تم رفع الصورة بنجاح' : 'Image uploaded';
                    } catch (err) {
                      fieldStatusEl.textContent = '';
                      showToast(err.message, 'error');
                    } finally {
                      customImageUploading[key] = false;
                      fieldFileInput.value = '';
                    }
                  },
                });

                return el(
                  'div',
                  { className: 'sm:col-span-2 space-y-2 rounded-xl border border-sky-200 dark:border-slate-800 p-3 bg-sky-50/70 dark:bg-[#0B0F17]' },
                  el('label', {
                    className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                    text: `${fLabel}${isReq ? ' *' : ''}`,
                  }),
                  el(
                    'div',
                    { className: 'flex flex-wrap items-center gap-3' },
                    fieldFileInput,
                    el(
                      'button',
                      {
                        type: 'button',
                        className:
                          'inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap',
                        onClick: () => fieldFileInput.click(),
                      },
                      svgIcon('upload', 'w-4 h-4'),
                      el('span', { text: isAr ? 'رفع صورة' : 'Upload Image' })
                    ),
                    fieldStatusEl,
                    fieldPreview,
                    fieldRemoveBtn
                  )
                );
              }

              if (fType === 'textarea') {
                const ta = el('textarea', {
                  rows: '2',
                  required: isReq,
                  placeholder: f.placeholder || fLabel,
                  className:
                    'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
                });
                customFieldInputs[key] = ta;
                return el(
                  'div',
                  { className: 'sm:col-span-2 space-y-1.5' },
                  el('label', {
                    className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                    text: `${fLabel}${isReq ? ' *' : ''}`,
                  }),
                  ta
                );
              }

              const inp = el('input', {
                type: fType === 'number' ? 'number' : 'text',
                ...(fType === 'number' ? { step: 'any', inputmode: 'decimal' } : {}),
                required: isReq,
                placeholder: f.placeholder || fLabel,
                className:
                  'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500',
              });
              customFieldInputs[key] = inp;
              return el(
                'div',
                { className: 'space-y-1.5' },
                el('label', {
                  className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                  text: `${fLabel}${isReq ? ' *' : ''}`,
                }),
                inp
              );
            })
          )
        : null,

      // Proof image upload (manual deposits only)
      !isAutoMethod
        ? el(
            'div',
            { className: 'space-y-2' },
            el('label', {
              className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
              text: `${isAr ? 'صورة إثبات التحويل' : 'Transfer Proof Image'}${activeMethod.requires_proof ? ' *' : isAr ? ' (اختياري)' : ' (optional)'}`,
            }),
            el(
              'div',
              { className: 'flex flex-wrap items-center gap-3' },
              proofFileInput,
              el(
                'button',
                {
                  type: 'button',
                  className:
                    'inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap',
                  onClick: (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    proofFileInput.click();
                  },
                },
                svgIcon('upload', 'w-4 h-4'),
                el('span', { text: isAr ? 'اختيار صورة الإثبات' : 'Choose Proof Image' })
              ),
              proofStatusEl,
              proofPreviewImg,
              proofRemoveBtn
            )
          )
        : null,

      el(
        'div',
        { className: 'space-y-1.5' },
        el('label', {
          className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
          text: t(lang, 'notesOptional'),
        }),
        noteInput
      ),

      el('button', {
        type: 'submit',
        className:
          'w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-sm font-semibold transition-all cursor-pointer shadow-sm whitespace-nowrap',
        text: isAutoMethod
          ? effectiveSamMode === 'invoice'
            ? isAr ? 'إنشاء رابط الدفع التلقائي ⚡' : 'Generate Auto Payment Link ⚡'
            : isAr ? 'تحقق من الحوالة وإضافة الرصيد تلقائياً ⚡' : 'Verify Transfer & Credit Now ⚡'
          : t(lang, 'submitRecharge'),
      })
    ),

    pendingInvoiceSection
  );
}

// ==================== NOTIFICATIONS VIEW («الإشعارات») ====================

export function renderNotificationsView() {
  const { lang, userNotifications, user, settings, userTelegramInfo } = state;
  const isAr = lang === 'ar';
  const tgFeatureEnabled = Boolean(
    userTelegramInfo ? userTelegramInfo.enabled : settings?.customer_telegram_notify_enabled
  );
  const botUsername = String(
    userTelegramInfo?.bot_username || settings?.telegram_bot_username || ''
  ).trim();
  const linkToken = String(userTelegramInfo?.link_token || '').trim();
  const currentChatId = String(
    user?.telegram_chat_id || userTelegramInfo?.telegram_chat_id || ''
  ).trim();
  const currentTgUser = String(
    user?.telegram_username || userTelegramInfo?.telegram_username || ''
  ).trim();
  const notifyEnabled =
    user?.telegram_notify_enabled !== undefined
      ? Boolean(user.telegram_notify_enabled)
      : userTelegramInfo?.telegram_notify_enabled !== false;

  let telegramCard = null;
  if (tgFeatureEnabled && user) {
    const chatIdIn = el('input', {
      type: 'text',
      dir: 'ltr',
      value: currentChatId,
      placeholder: isAr ? 'مثال: 123456789' : 'e.g. 123456789',
      className:
        'flex-1 min-w-[160px] rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white',
    });
    const notifyCb = el('input', {
      type: 'checkbox',
      checked: notifyEnabled,
      className: 'w-4 h-4 accent-[#0284C7] cursor-pointer',
    });

    const deepLinkUrl =
      botUsername && linkToken
        ? `https://t.me/${encodeURIComponent(botUsername)}?start=link_${encodeURIComponent(linkToken)}`
        : '';

    telegramCard = el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-3.5 shadow-sm',
      },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        el(
          'div',
          { className: 'flex items-center gap-2.5' },
          el(
            'span',
            {
              className:
                'inline-flex items-center justify-center w-8 h-8 rounded-xl bg-sky-50 dark:bg-sky-950/50 text-[#0284C7] dark:text-[#38BDF8] border border-sky-200 dark:border-sky-800',
            },
            svgIcon('send', 'w-4 h-4')
          ),
          el(
            'div',
            {},
            el('h2', {
              className: 'text-sm font-bold text-slate-900 dark:text-white',
              text: isAr ? 'إشعارات الطلبات الفورية عبر تيليجرام' : 'Instant Telegram Order Notifications',
            }),
            el('p', {
              className: 'text-[11px] text-slate-500 dark:text-slate-400',
              text: isAr
                ? 'استلم نتيجة طلبك والكود فور التنفيذ أو الإرجاع مباشرة على تيليجرام.'
                : 'Receive order results, codes, and refund notices directly on Telegram.',
            })
          )
        ),
        el('span', {
          className: `px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${
            currentChatId
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
          }`,
          text: currentChatId
            ? currentTgUser
              ? `${isAr ? 'مرتبط:' : 'Linked:'} @${currentTgUser}`
              : isAr
                ? 'مرتبط ✓'
                : 'Linked ✓'
            : isAr
              ? 'غير مرتبط'
              : 'Not Linked',
        })
      ),

      deepLinkUrl
        ? el(
            'div',
            {
              className:
                'flex flex-wrap items-center gap-2 rounded-xl border border-sky-100 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] p-3',
            },
            el('a', {
              href: deepLinkUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className:
                'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer',
              text: isAr ? `1. فتح بوت @${botUsername} والضغط Start ✈️` : `1. Open @${botUsername} & Press Start ✈️`,
            }),
            el('button', {
              type: 'button',
              className:
                'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] cursor-pointer',
              text: isAr ? '2. التحقق من الربط تلقائياً' : '2. Verify Telegram Link',
              onClick: async () => {
                try {
                  const res = await apiFetch('/api/user/telegram/sync', { method: 'POST' });
                  const tgFresh = await apiFetch('/api/user/telegram', { silent: true }).catch(() => null);
                  setState({
                    ...(res.user ? { user: res.user } : {}),
                    ...(tgFresh ? { userTelegramInfo: tgFresh } : {}),
                  });
                  showToast(
                    isAr ? 'تم ربط حساب تيليجرام بنجاح ✅' : 'Telegram account linked successfully ✅',
                    'success'
                  );
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            })
          )
        : null,

      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        chatIdIn,
        el('button', {
          type: 'button',
          className:
            'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-semibold cursor-pointer',
          text: isAr ? 'حفظ' : 'Save',
          onClick: async () => {
            try {
              const res = await apiFetch('/api/user/telegram', {
                method: 'PATCH',
                body: {
                  telegram_chat_id: chatIdIn.value.trim(),
                  telegram_notify_enabled: notifyCb.checked,
                },
              });
              setState({ ...(res.user ? { user: res.user } : {}) });
              showToast(isAr ? 'تم حفظ إعدادات تيليجرام' : 'Telegram settings saved', 'success');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        }),
        currentChatId
          ? el('button', {
              type: 'button',
              className:
                'px-3 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-sky-100 cursor-pointer',
              text: isAr ? 'اختبار' : 'Test',
              onClick: async () => {
                try {
                  await apiFetch('/api/user/telegram/test', { method: 'POST' });
                  showToast(isAr ? 'تم إرسال رسالة تجريبية إلى تيليجرام' : 'Test message sent', 'success');
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            })
          : null,
        currentChatId
          ? el('button', {
              type: 'button',
              className:
                'px-3 py-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-xs font-semibold text-rose-600 dark:text-rose-400 cursor-pointer',
              text: isAr ? 'إلغاء الربط' : 'Unlink',
              onClick: async () => {
                try {
                  const res = await apiFetch('/api/user/telegram', {
                    method: 'PATCH',
                    body: { telegram_chat_id: '' },
                  });
                  const tgFresh = await apiFetch('/api/user/telegram', { silent: true }).catch(() => null);
                  setState({
                    ...(res.user ? { user: res.user } : {}),
                    ...(tgFresh ? { userTelegramInfo: tgFresh } : {}),
                  });
                  showToast(isAr ? 'تم إلغاء ربط تيليجرام' : 'Telegram unlinked', 'success');
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            })
          : null
      ),
      el(
        'label',
        { className: 'inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer' },
        notifyCb,
        el('span', {
          text: isAr ? 'استلام إشعارات حالة الطلبات عبر تيليجرام' : 'Receive order status alerts on Telegram',
        })
      )
    );
  }

  return el(
    'div',
    { className: 'max-w-3xl mx-auto space-y-5' },
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el('h1', {
        className: 'text-xl font-bold text-slate-900 dark:text-white',
        text: t(lang, 'notifications'),
      }),
      el('button', {
        type: 'button',
        className:
          'px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer shadow-xs',
        text: t(lang, 'home'),
        onClick: () => navigate('store'),
      })
    ),
    telegramCard,
    userNotifications.length === 0
      ? el('p', {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-10 text-center text-sm text-slate-500 dark:text-slate-400 shadow-sm',
          text: isAr ? 'لا توجد إشعارات حالياً.' : 'No notifications yet.',
        })
      : el(
          'div',
          { className: 'space-y-3' },
          ...userNotifications.map((n) =>
            el(
              'div',
              {
                className: `rounded-2xl border p-4 space-y-2 transition-colors shadow-sm ${
                  n.is_read
                    ? 'border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827]'
                    : 'border-[#0EA5E9] dark:border-sky-500/50 bg-sky-50/70 dark:bg-[#111827]'
                }`,
              },
              el(
                'div',
                { className: 'flex items-start justify-between gap-3' },
                el(
                  'div',
                  { className: 'space-y-1' },
                  el('h3', {
                    className: 'text-sm font-bold text-slate-900 dark:text-white',
                    text: n.title,
                  }),
                  el('p', {
                    className: 'text-xs text-slate-600 dark:text-slate-300 leading-relaxed',
                    text: n.message,
                  }),
                  el('p', {
                    className: 'text-[11px] font-mono-num text-slate-500 dark:text-slate-400',
                    text: n.created_at,
                  })
                ),
                !n.is_read
                  ? el('button', {
                      type: 'button',
                      className:
                        'px-3 py-1.5 rounded-lg bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-[11px] font-semibold cursor-pointer shrink-0 whitespace-nowrap',
                      text: isAr ? 'تمت القراءة' : 'Mark Read',
                      onClick: async () => {
                        await apiFetch(`/api/notifications/${n.id}/read`, { method: 'PATCH', silent: true });
                        const updated = userNotifications.map((item) =>
                          item.id === n.id ? { ...item, is_read: 1 } : item
                        );
                        setState({
                          userNotifications: updated,
                          unreadNotificationsCount: updated.filter((item) => !item.is_read).length,
                        });
                      },
                    })
                  : el('span', {
                      className: 'text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0',
                      text: isAr ? 'مقروء ✓' : 'Read ✓',
                    })
              )
            )
          )
        )
  );
}

// ==================== AGENTS DIRECTORY («الوكلاء المعتمدون») ====================

export function renderAgentsView() {
  const { lang, agents } = state;
  const isAr = lang === 'ar';

  return el(
    'div',
    { className: 'max-w-4xl mx-auto space-y-5' },
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el(
        'div',
        {},
        el('h1', {
          className: 'text-xl font-bold text-slate-900 dark:text-white',
          text: t(lang, 'agents'),
        }),
        el('p', {
          className: 'text-xs text-slate-600 dark:text-slate-300 mt-1',
          text: isAr
            ? 'يمكنك الشحن والتعامل المباشر عبر وكلاء JOZEF CARD المعتمدين'
            : 'Authorized local agents for JOZEF CARD wallet top-ups',
        })
      ),
      el('button', {
        type: 'button',
        className:
          'px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer shadow-xs',
        text: t(lang, 'home'),
        onClick: () => navigate('store'),
      })
    ),
    agents.length === 0
      ? el('p', {
          className:
            'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-10 text-center text-sm text-slate-500 dark:text-slate-400 shadow-sm',
          text: isAr ? 'لا يوجد وكلاء مسجلون حالياً.' : 'No authorized agents listed.',
        })
      : el(
          'div',
          { className: 'grid grid-cols-1 md:grid-cols-2 gap-4' },
          ...agents.map((a) =>
            el(
              'div',
              {
                className:
                  'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-2.5 shadow-sm',
              },
              el(
                'div',
                { className: 'flex items-center justify-between gap-2' },
                el('h3', {
                  className: 'text-base font-bold text-slate-900 dark:text-white',
                  text: a.name,
                }),
                a.call_sign
                  ? el('span', {
                      className:
                        'rounded-lg bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 px-2.5 py-0.5 text-xs font-bold text-[#0284C7] dark:text-[#38BDF8]',
                      text: a.call_sign,
                    })
                  : null
              ),
              a.address
                ? el('p', {
                    className: 'text-xs text-slate-600 dark:text-slate-300',
                    text: `${isAr ? 'العنوان:' : 'Address:'} ${a.address}`,
                  })
                : null,
              a.phone
                ? el(
                    'div',
                    { className: 'flex items-center justify-between pt-2 border-t border-sky-100 dark:border-slate-800' },
                    el('span', {
                      dir: 'ltr',
                      className: 'text-sm font-mono-num font-bold text-slate-900 dark:text-white',
                      text: a.phone,
                    }),
                    el('button', {
                      type: 'button',
                      className:
                        'px-3 py-1 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] hover:bg-sky-100 dark:hover:bg-slate-800 text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] cursor-pointer',
                      text: isAr ? 'نسخ الرقم' : 'Copy Phone',
                      onClick: async () => {
                        await navigator.clipboard.writeText(a.phone);
                        showToast(t(lang, 'copied'), 'success');
                      },
                    })
                  )
                : null
            )
          )
        )
  );
}

// ==================== REFERRALS VIEW («الإحالات والعمولات») ====================

export function renderReferralsView() {
  const { lang, userReferrals, currency, settings } = state;
  const isAr = lang === 'ar';
  const rates = settings.exchange_rates || { USD: 1 };
  const refCode = userReferrals?.referral_code || state.user?.referral_code || '';
  const refLink = refCode ? `${window.location.origin}/?ref=${encodeURIComponent(refCode)}` : '';
  const rows = userReferrals?.referrals || [];

  return el(
    'div',
    { className: 'max-w-3xl mx-auto space-y-5' },
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el('h1', {
        className: 'text-xl font-bold text-slate-900 dark:text-white',
        text: t(lang, 'referrals'),
      }),
      el('button', {
        type: 'button',
        className:
          'px-3.5 py-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer shadow-xs',
        text: t(lang, 'home'),
        onClick: () => navigate('store'),
      })
    ),

    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-4 shadow-sm',
      },
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-4' },
        el(
          'div',
          { className: 'rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] p-4' },
          el('p', {
            className: 'text-xs text-slate-600 dark:text-slate-300',
            text: isAr ? 'كود الإحالة الخاص بك' : 'Your Referral Code',
          }),
          el('p', {
            dir: 'ltr',
            className: 'text-lg font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] mt-1',
            text: refCode || '—',
          })
        ),
        el(
          'div',
          { className: 'rounded-xl bg-emerald-50 dark:bg-emerald-950/30 p-4 border border-emerald-200 dark:border-emerald-800' },
          el('p', {
            className: 'text-xs text-emerald-700 dark:text-emerald-300',
            text: isAr ? 'إجمالي عمولات الإحالة المكتسبة' : 'Total Commission Earned',
          }),
          el('p', {
            className: 'text-lg font-mono-num font-bold text-emerald-700 dark:text-emerald-300 mt-1',
            text: formatMoney(userReferrals?.total_commission_usd || 0, currency, rates),
          })
        )
      ),
      refLink
        ? el(
            'div',
            { className: 'space-y-1.5' },
            el('p', {
              className: 'text-xs font-semibold text-slate-700 dark:text-slate-300',
              text: isAr ? 'رابط الدعوة المباشر:' : 'Invite Link:',
            }),
            el(
              'div',
              { className: 'flex items-center gap-2' },
              el('input', {
                type: 'text',
                readOnly: true,
                dir: 'ltr',
                value: refLink,
                className:
                  'flex-1 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/60 dark:bg-[#0B0F17] px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-slate-100',
              }),
              el('button', {
                type: 'button',
                className:
                  'px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-semibold cursor-pointer whitespace-nowrap',
                text: isAr ? 'نسخ الرابط' : 'Copy Link',
                onClick: async () => {
                  await navigator.clipboard.writeText(refLink);
                  showToast(t(lang, 'copied'), 'success');
                },
              })
            )
          )
        : null
    ),

    el(
      'div',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden shadow-sm',
      },
      el('div', {
        className: 'px-5 py-3.5 border-b border-sky-100 dark:border-slate-800 text-sm font-bold text-slate-900 dark:text-white',
        text: isAr ? `المسجلون عبر رابطك (${rows.length})` : `Referred Users (${rows.length})`,
      }),
      rows.length === 0
        ? el('p', {
            className: 'p-8 text-center text-xs text-slate-500 dark:text-slate-400',
            text: isAr ? 'لم ينضم أي مستخدم عبر رابط إحالتك بعد.' : 'No referred users yet.',
          })
        : el(
            'div',
            { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
            ...rows.map((r) =>
              el(
                'div',
                { className: 'p-4 flex items-center justify-between gap-4 text-xs' },
                el(
                  'div',
                  {},
                  el('p', { className: 'font-bold text-slate-900 dark:text-white', text: `@${r.referred_username}` }),
                  el('p', { className: 'font-mono-num text-slate-500 dark:text-slate-400', text: r.joined_at })
                ),
                el('span', {
                  className: 'font-mono-num font-bold text-emerald-600 dark:text-emerald-400',
                  text: `+${formatMoney(r.commission_usd || 0, currency, rates)}`,
                })
              )
            )
          )
    )
  );
}

// ==================== API DOCS VIEW («JOZEF CARD API — توثيق المطورين») ====================

function openApiManageAction() {
  const { lang = 'ar', user = null } = state || {};
  const isAr = lang === 'ar';
  if (!user) {
    navigate('register');
    return;
  }
  if (user.api_enabled || user.role === 'admin') {
    setState({ modal: { type: 'api-token' } });
    return;
  }
  showToast(
    isAr
      ? 'تواصل مع الإدارة لتفعيل مفتاح API لحسابك أولاً'
      : 'Please contact Admin to enable API access for your account',
    'info'
  );
}

export function renderApiDocsNavbar() {
  const { lang = 'ar', theme = 'light' } = state || {};
  const settings = state?.settings && typeof state.settings === 'object' ? state.settings : {};
  const isAr = lang === 'ar';
  const navBtnCls =
    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-slate-800 hover:border-[#0EA5E9] hover:text-[#0284C7] dark:hover:text-[#38BDF8] text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap';

  return el(
    'header',
    {
      className:
        'sticky top-0 z-30 border-b border-sky-200 dark:border-slate-800 bg-white/95 dark:bg-[#05070B]/95 backdrop-blur-md',
    },
    el(
      'div',
      {
        className:
          'mx-auto max-w-5xl px-4 py-3 flex flex-wrap items-center justify-between gap-3',
      },
      el(
        'div',
        { className: 'flex items-center gap-2' },
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center justify-center w-8 h-8 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:border-[#0EA5E9] cursor-pointer transition-colors',
            'aria-label': t(lang, 'openMenu'),
            onClick: () => setState({ sidebarOpen: true }),
          },
          svgIcon('menu', 'w-4 h-4')
        ),
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-2 text-[#0284C7] dark:text-[#38BDF8] font-extrabold text-sm sm:text-base tracking-tight cursor-pointer',
            onClick: () => navigate('api-docs'),
          },
          svgIcon('git-branch', 'w-5 h-5'),
          el('span', { text: `${settings?.store_name || 'JOZEF CARD'} API` })
        )
      ),
      el(
        'nav',
        {
          className: 'flex flex-wrap items-center gap-1.5 sm:gap-2',
          'aria-label': isAr ? 'روابط توثيق API' : 'API Documentation Navigation',
        },
        el(
          'button',
          {
            type: 'button',
            className: navBtnCls,
            onClick: () => navigate('store'),
          },
          svgIcon('home', 'w-3.5 h-3.5'),
          el('span', { text: isAr ? 'المتجر' : 'Store' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: navBtnCls,
            onClick: openApiManageAction,
          },
          svgIcon('wrench', 'w-3.5 h-3.5'),
          el('span', { text: isAr ? 'إدارة API' : 'Manage API' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: navBtnCls,
            onClick: () => setState({ modal: { type: 'api-products-preview', data: { viewMode: 'table', query: '' } } }),
          },
          svgIcon('list', 'w-3.5 h-3.5'),
          el('span', { text: isAr ? 'المنتجات' : 'Products' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: navBtnCls,
            onClick: () => {
              const tgUrl = settings?.telegram_support_url;
              if (tgUrl && isSafeHref(tgUrl, false)) {
                const a = document.createElement('a');
                a.href = tgUrl;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.click();
              } else {
                navigate('agents');
              }
            },
          },
          svgIcon('send', 'w-3.5 h-3.5'),
          el('span', { text: isAr ? 'الدعم' : 'Support' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: navBtnCls,
            onClick: () => toggleTheme(),
          },
          svgIcon(theme === 'dark' ? 'sun' : 'moon', 'w-3.5 h-3.5'),
          el('span', { text: isAr ? 'المظهر' : 'Theme' })
        ),
        el(
          'button',
          {
            type: 'button',
            className:
              'px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#111827] text-[11px] font-bold text-slate-700 dark:text-slate-300 hover:border-[#0EA5E9] cursor-pointer transition-colors',
            text: isAr ? 'EN' : 'عربي',
            onClick: () => toggleLanguage(),
          }
        )
      )
    )
  );
}

export function renderApiDocsView() {
  const { lang = 'ar', user = null } = state || {};
  const settings = state?.settings && typeof state.settings === 'object' ? state.settings : {};
  const isAr = lang === 'ar';
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : '';
  const baseUrl = `${origin}/api`;
  const isApiUnlocked = Boolean(user?.api_enabled) || user?.role === 'admin';
  const activeToken =
    isApiUnlocked && user?.api_token ? String(user.api_token) : 'YOUR_API_TOKEN';

  const copyCodeBlock = async (content) => {
    try {
      if (!navigator?.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(String(content ?? ''));
      showToast(t(lang, 'copied'), 'success');
    } catch {
      showToast(isAr ? 'تعذر النسخ التلقائي' : 'Copy failed', 'error');
    }
  };

  const cardCls =
    'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 sm:p-6 shadow-sm space-y-4';

  const renderSectionHeader = (titleText, iconName) =>
    el(
      'div',
      { className: 'flex items-center gap-2.5' },
      el('span', { className: 'w-1 h-5 rounded-full bg-[#0284C7] dark:bg-[#0EA5E9] shrink-0' }),
      svgIcon(iconName, 'w-5 h-5 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
      el('h2', {
        className: 'text-base sm:text-lg font-extrabold text-slate-900 dark:text-white',
        text: titleText,
      })
    );

  const renderEndpointBar = (pathText, method = 'GET') =>
    el(
      'div',
      {
        dir: 'ltr',
        className:
          'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] px-3.5 py-2.5',
      },
      el(
        'span',
        {
          className:
            'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-mono-num font-bold',
        },
        el('span', { text: method })
      ),
      el('code', {
        className: 'text-xs sm:text-sm font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] break-all',
        text: pathText,
      })
    );

  const renderFullUrlRow = (fullUrl) =>
    el(
      'div',
      { className: 'flex flex-wrap items-center gap-2 text-xs' },
      el('span', {
        className: 'text-slate-600 dark:text-slate-300 font-medium',
        text: isAr ? 'الرابط الكامل:' : 'Full URL:',
      }),
      el('code', {
        dir: 'ltr',
        className:
          'px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800 text-[11px] font-mono-num text-[#0284C7] dark:text-[#38BDF8] break-all',
        text: fullUrl,
      })
    );

  const renderCodeBox = (code, accentTop = false) =>
    el(
      'div',
      {
        className: `relative rounded-xl overflow-hidden border border-slate-800 bg-[#0B0F17] ${
          accentTop ? 'border-b-2 border-b-[#0284C7]' : ''
        }`,
      },
      el(
        'button',
        {
          type: 'button',
          className:
            'absolute top-2.5 end-2.5 z-10 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-bold cursor-pointer transition-colors shadow-sm',
          onClick: () => copyCodeBlock(code),
        },
        el('span', { text: isAr ? 'نسخ' : 'Copy' })
      ),
      el(
        'pre',
        {
          dir: 'ltr',
          className: 'overflow-x-auto p-4 pe-16 text-xs font-mono-num text-slate-200 leading-relaxed',
        },
        code
      )
    );

  const productsArrayExample = JSON.stringify(
    [
      {
        id: 12,
        category_id: 2,
        category_name: 'PUBG Mobile',
        name: 'PUBG Mobile — 60 UC',
        price: 0.96,
        product_type: 'api',
        min_qty: 1,
        max_qty: 100,
        available: true,
        params: ['playerId'],
      },
    ],
    null,
    2
  );

  const newOrderSuccessExample = JSON.stringify(
    {
      status: 'OK',
      data: {
        order_id: 1048,
        order_code: 'JZF-849201-A9B',
        order_uuid: '550e8400-e29b-41d4-a716-446655440000',
        status: 'wait',
        price: 1.84,
        qty: 1.92,
        data: {
          playerId: '5123456789',
          anyKey: 'customValue',
        },
        replay_api: '',
      },
    },
    null,
    2
  );

  const checkOrderExample = JSON.stringify(
    {
      status: 'OK',
      data: [
        {
          order_id: 1048,
          order_code: 'JZF-849201-A9B',
          order_uuid: '550e8400-e29b-41d4-a716-446655440000',
          status: 'done',
          price: 1.84,
          qty: 1.92,
          replay_api: 'CARD-XXXX-9910-ABCD',
          data: {
            playerId: '5123456789',
          },
          created_at: '2026-03-20 12:30:00',
        },
      ],
    },
    null,
    2
  );

  const profileExample = JSON.stringify(
    {
      status: 'OK',
      balance: 125.75,
      balance_usd: 125.75,
      currency: 'USD',
      user: {
        id: 7,
        name: 'Jozef Partner',
      },
    },
    null,
    2
  );

  const fullJsSnippet = isAr
    ? `// مثال لإنشاء طلب والتحقق منه باستخدام Fetch API
const API_BASE = '${baseUrl}';
const API_TOKEN = '${activeToken}';

const createOrder = async () => {
  const productId = 12;
  const quantity = 1.92;
  const playerId = '5123456789';
  const orderUuid = crypto.randomUUID();

  const url = \`\${API_BASE}/client/api/newOrder/\${productId}/params?qty=\${quantity}&playerId=\${playerId}&order_uuid=\${orderUuid}\`;

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'api-token': API_TOKEN
    }
  });
  const data = await res.json();
  console.log('Order response:', data);

  // التحقق من الحالة عبر order_uuid
  if (data.status === 'OK') {
    const checkUrl = \`\${API_BASE}/client/api/check?orders=[\${orderUuid}]&uuid=1\`;
    const checkRes = await fetch(checkUrl, { headers: { 'api-token': API_TOKEN } });
    const checkData = await checkRes.json();
    console.log('Order status:', checkData?.data?.[0]?.status, 'Reply:', checkData?.data?.[0]?.replay_api);
  }
};

createOrder();`
    : `// Create an order and verify status using Fetch API
const API_BASE = '${baseUrl}';
const API_TOKEN = '${activeToken}';

const createOrder = async () => {
  const productId = 12;
  const quantity = 1.92;
  const playerId = '5123456789';
  const orderUuid = crypto.randomUUID();

  const url = \`\${API_BASE}/client/api/newOrder/\${productId}/params?qty=\${quantity}&playerId=\${playerId}&order_uuid=\${orderUuid}\`;

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'api-token': API_TOKEN
    }
  });
  const data = await res.json();
  console.log('Order response:', data);

  if (data.status === 'OK') {
    const checkUrl = \`\${API_BASE}/client/api/check?orders=[\${orderUuid}]&uuid=1\`;
    const checkRes = await fetch(checkUrl, { headers: { 'api-token': API_TOKEN } });
    const checkData = await checkRes.json();
    console.log('Order status:', checkData?.data?.[0]?.status, 'Reply:', checkData?.data?.[0]?.replay_api);
  }
};

createOrder();`;

  const statusRows = [
    {
      code: 'accept',
      ar: 'تم قبول الطلب وجارٍ التنفيذ لدى المزوّد',
      en: 'Accepted and currently processing',
      cls: 'text-[#0284C7] dark:text-[#38BDF8]',
    },
    {
      code: 'wait',
      ar: 'قيد الانتظار في طابور المعالجة',
      en: 'Waiting in queue',
      cls: 'text-amber-700 dark:text-amber-400',
    },
    {
      code: 'reject',
      ar: 'تم رفض الطلب (استرجاع الرصيد تلقائياً)',
      en: 'Rejected (balance refunded automatically)',
      cls: 'text-amber-700 dark:text-amber-400',
    },
    {
      code: 'done',
      ar: 'اكتمل الطلب بنجاح (بيانات البطاقة / الكود داخل replay_api)',
      en: 'Completed successfully (cards/codes inside replay_api)',
      cls: 'text-emerald-700 dark:text-emerald-400',
    },
    {
      code: 'fail',
      ar: 'فشل تنفيذ الطلب',
      en: 'Execution failed',
      cls: 'text-rose-700 dark:text-rose-400',
    },
  ];

  const policyItems = [
    {
      icon: 'fingerprint',
      ar: 'order_uuid إجباري لكل طلب، وأي طلب مكرر بنفس order_uuid يعيد نفس النتيجة دون خصم مزدوج.',
      en: 'order_uuid is required per order; repeating a request with the same order_uuid returns the same order without double-charging.',
    },
    {
      icon: 'ban',
      ar: 'لا يمكن تعديل أو إلغاء الطلب بعد إنشائه إذا تمت معالجته.',
      en: 'Orders cannot be modified or cancelled once processed.',
    },
    {
      icon: 'trending-up',
      ar: 'يجب أن تكون الكمية المطلوبة ضمن الحدود المتاحة للمنتج (min_qty إلى max_qty).',
      en: 'Order quantity must stay within the product limits (min_qty to max_qty).',
    },
    {
      icon: 'refresh',
      ar: 'في حال فشل مزود الخدمة، يتم استرجاع الرصيد تلقائياً إلى محفظتك.',
      en: 'If the external service provider fails or rejects the order, your balance is refunded automatically.',
    },
    {
      icon: 'check-circle',
      ar: 'عند نجاح الطلب نهائياً، لا يمكن استرجاع الرصيد تحت أي ظرف.',
      en: 'Once an order succeeds permanently, refunds cannot be issued under any circumstance.',
    },
    {
      icon: 'clock',
      ar: 'أوقات المعالجة: فورية وحتى 30 ثانية في المنتجات الرقمية.',
      en: 'Processing time: instant and up to 30 seconds for digital products.',
    },
  ];

  return el(
    'div',
    { className: 'mx-auto max-w-4xl space-y-5' },

    // 1. Top Hero Documentation Header Card
    el(
      'section',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-gradient-to-l from-[#0284C7] via-[#0369A1] to-[#0284C7] dark:from-[#111827] dark:via-[#0B0F17] dark:to-[#05070B] p-5 sm:p-6 shadow-sm',
      },
      el(
        'div',
        { className: 'flex items-center gap-4' },
        el(
          'div',
          {
            className:
              'w-12 h-12 rounded-xl bg-white/15 dark:bg-[#0EA5E9] text-white flex items-center justify-center shrink-0 shadow-md',
          },
          svgIcon('book', 'w-6 h-6')
        ),
        el(
          'div',
          { className: 'space-y-0.5' },
          el('p', {
            className: 'text-[11px] font-bold tracking-wider text-sky-100 dark:text-[#38BDF8]',
            text: settings?.store_name || 'JOZEF CARD',
          }),
          el('h1', {
            className: 'text-xl sm:text-2xl font-extrabold text-white',
            text: isAr ? 'توثيق API' : 'API Documentation',
          }),
          el('p', {
            className: 'text-xs sm:text-sm text-sky-50 dark:text-slate-300',
            text: isAr ? 'دليل الربط والخدمات للمطورين' : 'Developer Integration & Services Guide',
          })
        )
      )
    ),

    // 2. JOZEF CARD API Intro Card
    el(
      'section',
      { className: `${cardCls} text-center` },
      el(
        'div',
        { className: 'inline-flex items-center justify-center gap-2 text-[#0284C7] dark:text-[#38BDF8] font-extrabold text-xl sm:text-2xl' },
        el('span', { text: `${settings?.store_name || 'JOZEF CARD'} API` }),
        svgIcon('crown', 'w-6 h-6')
      ),
      el('p', {
        className: 'text-xs sm:text-sm text-slate-600 dark:text-slate-300 max-w-2xl mx-auto leading-relaxed',
        text: isAr
          ? 'واجهة برمجية احترافية لدمج المتجر في أنظمتك | تكامل آمن وسريع مع جميع الخدمات'
          : 'Professional REST API to integrate JOZEF CARD into your bots and systems | Fast and secure fulfillment across all digital services',
      }),
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-center gap-2.5 pt-1' },
        ...[
          { icon: 'shield', label: isAr ? 'دعم كامل' : 'Full Support' },
          { icon: 'zap', label: isAr ? 'استجابة فورية' : 'Instant Response' },
          { icon: 'refresh', label: 'Idempotency Keys' },
        ].map((item) =>
          el(
            'div',
            {
              className:
                'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8]',
            },
            svgIcon(item.icon, 'w-3.5 h-3.5'),
            el('span', { text: item.label })
          )
        )
      )
    ),

    // 3. Base URL Card
    el(
      'section',
      { className: `${cardCls} text-center` },
      el(
        'div',
        { className: 'inline-flex items-center justify-center gap-2 text-slate-900 dark:text-white font-extrabold text-lg sm:text-xl' },
        svgIcon('server', 'w-5 h-5 text-[#0284C7] dark:text-[#38BDF8]'),
        el('span', { text: 'Base URL' })
      ),
      el('p', {
        className: 'text-xs sm:text-sm text-slate-600 dark:text-slate-300',
        text: isAr ? 'الرابط الأساسي لجميع طلبات API' : 'Base URL for all API requests',
      }),
      el(
        'div',
        {
          dir: 'ltr',
          className:
            'mx-auto inline-flex max-w-full flex-wrap items-center justify-center gap-2.5 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] px-3.5 py-2',
        },
        el('code', {
          className: 'text-xs sm:text-sm font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] break-all',
          text: baseUrl,
        }),
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-xs font-bold cursor-pointer transition-colors',
            title: isAr ? 'نسخ Base URL' : 'Copy Base URL',
            onClick: () => copyCodeBlock(baseUrl),
          },
          svgIcon('copy', 'w-3.5 h-3.5'),
          el('span', { text: isAr ? 'نسخ' : 'Copy' })
        )
      ),
      el(
        'div',
        { className: 'inline-flex items-center justify-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400' },
        svgIcon('info', 'w-3.5 h-3.5'),
        el('span', {
          text: isAr ? 'جميع الإندبوينتس تبدأ بهذا الرابط' : 'All API endpoints begin with this base URL',
        })
      )
    ),

    // 4. Important Links Card (روابط مهمة)
    el(
      'section',
      { className: cardCls },
      renderSectionHeader(isAr ? 'روابط مهمة' : 'Important Links', 'link'),
      el(
        'div',
        { className: 'space-y-2.5' },
        el(
          'button',
          {
            type: 'button',
            className:
              'w-full flex items-center justify-between gap-3 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] hover:bg-sky-100/70 dark:hover:bg-slate-800/70 p-3.5 text-start cursor-pointer transition-colors',
            onClick: () =>
              setState({ modal: { type: 'api-products-preview', data: { viewMode: 'table', query: '' } } }),
          },
          el(
            'div',
            { className: 'flex items-center gap-3 min-w-0' },
            el(
              'div',
              {
                className:
                  'w-10 h-10 rounded-xl bg-white dark:bg-[#111827] border border-sky-200 dark:border-slate-700 text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center shrink-0',
              },
              svgIcon('package', 'w-5 h-5')
            ),
            el(
              'div',
              { className: 'min-w-0' },
              el('div', {
                className: 'text-sm font-bold text-slate-900 dark:text-white',
                text: isAr ? 'صفحة المنتجات API' : 'API Products Explorer',
              }),
              el('div', {
                className: 'text-xs text-slate-600 dark:text-slate-300',
                text: isAr
                  ? 'عرض جميع المنتجات المتاحة مع API بشكل مباشر'
                  : 'Inspect all API-enabled products, IDs, prices, and params live',
              })
            )
          ),
          el(
            'span',
            {
              className:
                'w-8 h-8 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0',
            },
            svgIcon('external-link', 'w-4 h-4')
          )
        ),
        el(
          'button',
          {
            type: 'button',
            className:
              'w-full flex items-center justify-between gap-3 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] hover:bg-sky-100/70 dark:hover:bg-slate-800/70 p-3.5 text-start cursor-pointer transition-colors',
            onClick: openApiManageAction,
          },
          el(
            'div',
            { className: 'flex items-center gap-3 min-w-0' },
            el(
              'div',
              {
                className:
                  'w-10 h-10 rounded-xl bg-white dark:bg-[#111827] border border-sky-200 dark:border-slate-700 text-[#0284C7] dark:text-[#38BDF8] flex items-center justify-center shrink-0',
              },
              svgIcon('key', 'w-5 h-5')
            ),
            el(
              'div',
              { className: 'min-w-0' },
              el('div', {
                className: 'text-sm font-bold text-slate-900 dark:text-white',
                text: isAr ? 'إدارة API' : 'Manage API Token',
              }),
              el('div', {
                className: 'text-xs text-slate-600 dark:text-slate-300',
                text: isAr
                  ? 'الحصول على التوكن وإدارتها بإعدادات API'
                  : 'View, copy, or rotate your personal api-token',
              })
            )
          ),
          el(
            'span',
            {
              className:
                'w-8 h-8 rounded-lg border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0',
            },
            svgIcon(isAr ? 'chevron-left' : 'chevron-right', 'w-4 h-4')
          )
        )
      )
    ),

    // Account API notice if guest or not enabled
    !user
      ? el(
          'div',
          {
            className:
              'rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-300',
          },
          el('span', {
            text: isAr
              ? 'سجّل الدخول لعرض مفتاح api-token الخاص بحسابك واختبار الطلبات الحية.'
              : 'Sign in to inspect your personal api-token and test live API calls.',
          }),
          el('button', {
            type: 'button',
            className: 'px-4 py-2 rounded-xl bg-[#0284C7] hover:bg-[#0EA5E9] text-white font-semibold cursor-pointer',
            text: t(lang, 'signIn'),
            onClick: () => navigate('register'),
          })
        )
      : !isApiUnlocked
        ? el(
            'div',
            {
              className:
                'rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 text-xs text-amber-800 dark:text-amber-300',
              text: isAr
                ? 'صلاحية الـ API غير مفعّلة لحسابك حالياً. تواصل مع إدارة JOZEF CARD لتفعيلها وتوليد التوكن.'
                : 'API access is not yet enabled on your account. Contact JOZEF CARD Admin to activate your API token.',
            }
          )
        : null,

    // 5. Authentication Card (المصادقة)
    el(
      'section',
      { className: cardCls },
      renderSectionHeader(isAr ? 'المصادقة (Authentication)' : 'Authentication', 'key'),
      el(
        'p',
        { className: 'text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed' },
        isAr ? 'يجب إرسال رمز الوصول الخاص بك في الهيدر مع كل طلب. يمكنك الحصول على التوكن من ' : 'Send your secret access token in the HTTP header on every request. Manage your token via ',
        el('button', {
          type: 'button',
          className: 'text-[#0284C7] dark:text-[#38BDF8] font-bold underline cursor-pointer',
          text: isAr ? 'صفحة إدارة API' : 'API Management',
          onClick: openApiManageAction,
        }),
        '.'
      ),
      el(
        'div',
        {
          dir: 'ltr',
          className:
            'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] px-3.5 py-2.5',
        },
        el(
          'span',
          {
            className:
              'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#0284C7] text-white text-[11px] font-mono-num font-bold',
          },
          svgIcon('lock', 'w-3 h-3'),
          el('span', { text: 'HEADER' })
        ),
        el('code', {
          className: 'text-xs sm:text-sm font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] break-all',
          text: `api-token: ${activeToken}`,
        })
      ),
      renderFullUrlRow(`${baseUrl}/client/api/profile`),
      renderCodeBox(
        `curl -X GET ${baseUrl}/client/api/profile \\\n  -H "api-token: ${activeToken}"`
      ),
      el(
        'div',
        {
          className:
            'flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-300',
        },
        svgIcon('alert', 'w-4 h-4 shrink-0'),
        el('span', {
          text: isAr
            ? 'لا تشارك التوكن مع أي شخص، وقم بتدويره بشكل دوري من لوحة الإدارة / إدارة API.'
            : 'Never share your token publicly, and rotate it periodically from Admin / API Management.',
        })
      )
    ),

    // 6. Endpoint 1: Get Products
    el(
      'section',
      { id: 'endpoint-products', className: cardCls },
      renderSectionHeader(isAr ? 'جلب المنتجات' : 'Get Products', 'package'),
      renderEndpointBar('/client/api/products', 'GET'),
      el(
        'div',
        { className: 'space-y-2 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed' },
        el(
          'p',
          {},
          isAr
            ? 'هذا الإندبوينت يعيد مصفوفة JSON مباشرة '
            : 'This endpoint returns a direct JSON Array ',
          el('code', {
            dir: 'ltr',
            className: 'px-1.5 py-0.5 rounded bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-700 font-mono-num text-[#0284C7] dark:text-[#38BDF8]',
            text: '[...]',
          }),
          isAr
            ? ' (وليس كائناً يحتوي على products)، وتتغير الأسعار تلقائياً حسب مستوى المستخدم (VIP) والهامش الربحي. يمكنك أيضاً فتح '
            : ' (not an object wrapping products), with pricing tailored to your VIP tier / margin. You can also open ',
          el('button', {
            type: 'button',
            className: 'text-[#0284C7] dark:text-[#38BDF8] font-bold underline cursor-pointer',
            text: isAr ? 'صفحة المنتجات API' : 'API Products Page',
            onClick: () =>
              setState({ modal: { type: 'api-products-preview', data: { viewMode: 'table', query: '' } } }),
          }),
          isAr ? ' لعرضها بشكل مباشر.' : ' for a live preview.'
        )
      ),
      renderFullUrlRow(`${baseUrl}/client/api/products`),
      renderCodeBox(
        `curl -X GET ${baseUrl}/client/api/products \\\n  -H "api-token: ${activeToken}"`
      ),
      renderCodeBox(productsArrayExample)
    ),

    // 7. Endpoint 2: Create New Order
    el(
      'section',
      { id: 'endpoint-new-order', className: cardCls },
      renderSectionHeader(isAr ? 'إنشاء طلب جديد' : 'Create New Order', 'plus-circle'),
      renderEndpointBar('/client/api/newOrder/{product_id}/params', 'GET'),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs' },
        ...[
          {
            key: 'qty',
            ar: 'الكمية المطلوبة (يدعم الكميات العشرية مثل qty=1.92).',
            en: 'Requested quantity (supports decimals like qty=1.92).',
          },
          {
            key: 'playerId',
            ar: 'معرّف اللاعب أو الحساب المطلوب شحنه حسب المنتج.',
            en: 'Target player/account identifier defined by product params.',
          },
          {
            key: 'anyKey',
            ar: 'أي معامل إضافي يطلبه المنتج (مثل السيرفر أو المنطقة).',
            en: 'Any additional product parameter (such as server/zone).',
          },
          {
            key: 'order_uuid',
            ar: 'معرّف فريد لكل طلب لمنع التكرار (Idempotency Key).',
            en: 'Unique UUID per order to prevent duplicate charges.',
          },
        ].map((param) =>
          el(
            'div',
            {
              className:
                'rounded-xl border border-sky-200 dark:border-slate-800 bg-sky-50/70 dark:bg-[#0B0F17] p-3 space-y-1',
            },
            el('code', {
              dir: 'ltr',
              className: 'text-xs font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8]',
              text: param.key,
            }),
            el('p', {
              className: 'text-slate-600 dark:text-slate-300 leading-relaxed',
              text: isAr ? param.ar : param.en,
            })
          )
        )
      ),
      renderFullUrlRow(
        `${baseUrl}/client/api/newOrder/12/params?qty=1.92&playerId=5123456789&anyKey=S101&order_uuid=550e8400-e29b-41d4-a716-446655440000`
      ),
      renderCodeBox(
        `curl -X GET "${baseUrl}/client/api/newOrder/12/params?qty=1.92&playerId=5123456789&anyKey=S101&order_uuid=550e8400-e29b-41d4-a716-446655440000" \\\n  -H "api-token: ${activeToken}"`
      ),
      renderCodeBox(newOrderSuccessExample),
      el(
        'div',
        { className: 'grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs' },
        el(
          'div',
          {
            className:
              'rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 space-y-1',
          },
          el('div', {
            dir: 'ltr',
            className: 'font-mono-num font-bold text-rose-700 dark:text-rose-300',
            text: 'HTTP 402 — Insufficient balance',
          }),
          el('p', {
            className: 'text-rose-600 dark:text-rose-200',
            text: isAr
              ? 'رصيد المحفظة غير كافٍ لإتمام قيمة الطلب.'
              : 'Wallet balance is insufficient for the order total.',
          })
        ),
        el(
          'div',
          {
            className:
              'rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 space-y-1',
          },
          el('div', {
            dir: 'ltr',
            className: 'font-mono-num font-bold text-amber-800 dark:text-amber-300',
            text: 'HTTP 429 — Duplicate order within 60s',
          }),
          el('p', {
            className: 'text-amber-700 dark:text-amber-200',
            text: isAr
              ? 'Duplicate order: same product and playerId within 60 seconds.'
              : 'Duplicate order: same product and playerId within 60 seconds.',
          })
        )
      )
    ),

    // 8. Endpoint 3: Check Order Status
    el(
      'section',
      { id: 'endpoint-check', className: cardCls },
      renderSectionHeader(isAr ? 'التحقق من حالة الطلب' : 'Check Order Status', 'check-circle'),
      renderEndpointBar('/client/api/check?orders=[ID]&uuid=1', 'GET'),
      el(
        'p',
        { className: 'text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed' },
        isAr
          ? 'تعود الحالة الفعلية للطلب داخل data[0].status، بينما تظهر بيانات الحسابات الجاهزة أو البطاقات أو الأكواد المستلمة داخل الحقل replay_api.'
          : 'The live status is returned inside data[0].status, while ready account credentials, gift cards, or redeemed codes appear inside replay_api.'
      ),
      renderFullUrlRow(`${baseUrl}/client/api/check?orders=[1048]&uuid=1`),
      renderCodeBox(
        `curl -X GET "${baseUrl}/client/api/check?orders=[1048]&uuid=1" \\\n  -H "api-token: ${activeToken}"`
      ),
      renderCodeBox(checkOrderExample),
      el(
        'div',
        { className: 'overflow-x-auto rounded-xl border border-sky-200 dark:border-slate-800' },
        el(
          'table',
          { className: 'w-full text-xs text-start' },
          el(
            'thead',
            { className: 'bg-sky-50/70 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300' },
            el(
              'tr',
              {},
              el('th', { className: 'p-3 text-start font-mono-num', text: 'status' }),
              el('th', { className: 'p-3 text-start', text: isAr ? 'المعنى والحالة' : 'Meaning' })
            )
          ),
          el(
            'tbody',
            { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
            ...statusRows.map((row) =>
              el(
                'tr',
                {},
                el('td', { dir: 'ltr', className: `p-3 font-mono-num font-bold ${row.cls}`, text: row.code }),
                el('td', { className: 'p-3 text-slate-700 dark:text-slate-200', text: isAr ? row.ar : row.en })
              )
            )
          )
        )
      )
    ),

    // 9. Endpoint 4: Balance & Profile (الاستعلام عن الرصيد) — positioned directly above Policies matching screenshot 1
    el(
      'section',
      { id: 'endpoint-profile', className: cardCls },
      renderSectionHeader(isAr ? 'الاستعلام عن الرصيد' : 'Check Balance & Profile', 'credit-card'),
      renderEndpointBar('/client/api/profile', 'GET'),
      el('p', {
        className: 'text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed',
        text: isAr
          ? 'يعيد الرصيد الحالي والمعلومات الأساسية للمستخدم المرتبط بالتوكن.'
          : 'Returns the current wallet balance and core account profile associated with the api-token.',
      }),
      renderFullUrlRow(`${baseUrl}/client/api/profile`),
      renderCodeBox(
        `curl -X GET ${baseUrl}/client/api/profile \\\n  -H "api-token: ${activeToken}"`
      ),
      renderCodeBox(profileExample)
    ),

    // 10. Policies & Rules (القوانين والسياسات) — placed at the end before Complete JavaScript Example
    el(
      'section',
      { id: 'api-policies', className: cardCls },
      renderSectionHeader(isAr ? 'القوانين والسياسات' : 'Rules & Policies', 'scale'),
      el(
        'div',
        { className: 'divide-y divide-sky-100 dark:divide-slate-800' },
        ...policyItems.map((item) =>
          el(
            'div',
            { className: 'flex items-center gap-3 py-3 text-xs sm:text-sm text-slate-700 dark:text-slate-200' },
            svgIcon(item.icon, 'w-4 h-4 text-[#0284C7] dark:text-[#38BDF8] shrink-0'),
            el('span', { className: 'leading-relaxed', text: isAr ? item.ar : item.en })
          )
        )
      ),
      el(
        'div',
        {
          className:
            'flex items-center gap-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs font-semibold text-emerald-700 dark:text-emerald-300',
        },
        svgIcon('shield', 'w-4 h-4 shrink-0'),
        el('span', {
          text: isAr
            ? 'جميع الطلبات مسجلة ويمكن الرجوع إليها وتتبعها عبر لوحة التحكم في أي وقت.'
            : 'All API orders are permanently logged and auditable from your control panel.',
        })
      )
    ),

    // 11. Complete JavaScript Example (مثال متكامل)
    el(
      'section',
      { id: 'js-example', className: cardCls },
      renderSectionHeader(isAr ? 'مثال متكامل (JavaScript)' : 'Complete Example (JavaScript)', 'code'),
      renderCodeBox(fullJsSnippet, true)
    ),

    // 12. API Docs Footer
    el(
      'footer',
      {
        className:
          'rounded-2xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-5 py-4 text-center space-y-1.5 shadow-sm',
      },
      el(
        'p',
        { className: 'text-xs sm:text-sm font-semibold text-slate-900 dark:text-white flex items-center justify-center gap-1.5 flex-wrap' },
        el('span', { text: 'جميع الحقوق محفوظة | تم التطوير بواسطة' }),
        el('a', {
          href: 'https://t.me/Extra_tec',
          target: '_blank',
          rel: 'noopener noreferrer',
          dir: 'ltr',
          className:
            'font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] hover:text-[#0EA5E9] dark:hover:text-white underline-offset-4 hover:underline transition-colors',
          text: '@Extra_tec',
        })
      ),
      el(
        'p',
        { className: 'text-xs sm:text-sm text-slate-600 dark:text-slate-300 flex items-center justify-center gap-1.5 flex-wrap' },
        el('span', { text: 'للاستفسارات التقنية:' }),
        el('a', {
          href: 'https://t.me/Extra_tec',
          target: '_blank',
          rel: 'noopener noreferrer',
          dir: 'ltr',
          className:
            'font-mono-num font-bold text-[#0284C7] dark:text-[#38BDF8] hover:text-[#0EA5E9] dark:hover:text-white underline-offset-4 hover:underline transition-colors',
          text: '@Extra_tec',
        })
      )
    )
  );
}
