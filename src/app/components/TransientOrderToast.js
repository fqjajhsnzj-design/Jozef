import { el } from '../dom.js';
import { t } from '../i18n.js';
import { svgIcon } from '../icons.js';

const DEFAULT_DURATION_MS = 3000;
const COOLDOWN_TOAST_DURATION_MS = 2000;
const EXIT_TRANSITION_MS = 280;

let activeHostEl = null;
let activeCardEl = null;
let enterRafId = null;
let hideTimerId = null;
let removeTimerId = null;
let countdownTickId = null;
let pageHideBound = false;
let toastSequence = 0;

function cancelAllTimers() {
  if (enterRafId !== null) {
    try {
      window.cancelAnimationFrame(enterRafId);
    } catch {
      // ignore
    }
    enterRafId = null;
  }
  if (hideTimerId !== null) {
    clearTimeout(hideTimerId);
    hideTimerId = null;
  }
  if (removeTimerId !== null) {
    clearTimeout(removeTimerId);
    removeTimerId = null;
  }
  if (countdownTickId !== null) {
    clearInterval(countdownTickId);
    countdownTickId = null;
  }
}

function removeHostNode() {
  if (activeHostEl && activeHostEl.parentNode) {
    activeHostEl.parentNode.removeChild(activeHostEl);
  }
  activeHostEl = null;
  activeCardEl = null;
}

function ensurePageHideCleanup() {
  if (pageHideBound || typeof window === 'undefined') return;
  pageHideBound = true;
  window.addEventListener('pagehide', () => {
    clearOrderDispatchedToast();
  });
}

/**
 * Cancels all active timers and removes the transient order toast immediately.
 * Safe to call multiple times or on screen/route transitions.
 */
export function clearOrderDispatchedToast() {
  toastSequence += 1;
  cancelAllTimers();
  removeHostNode();
}

export function clearOrderCooldownToast() {
  clearOrderDispatchedToast();
}

/**
 * Displays a purely visual, non-blocking transient notification indicating that
 * the purchase request has been dispatched to the provider.
 *
 * Strictly isolated from order/provider API calls:
 * - Synchronous fire-and-forget; never delays, modifies, or gates request outcome.
 * - Renders outside `#app` so framework re-renders never interrupt animations.
 */
export function showOrderDispatchedToast({ lang = 'ar', durationMs = DEFAULT_DURATION_MS } = {}) {
  try {
    if (typeof document === 'undefined' || !document.body) return;

    ensurePageHideCleanup();
    clearOrderDispatchedToast();

    const seq = toastSequence;
    const isAr = lang !== 'en';
    const titleText = t(lang, 'orderSentToProvider');
    const subText = t(lang, 'orderSentToProviderSub');
    const safeDuration = Math.max(1500, Math.min(6000, Number(durationMs) || DEFAULT_DURATION_MS));

    const progressFill = el('div', {
      className:
        'h-full w-full origin-start bg-gradient-to-r from-[#0284C7] via-[#0EA5E9] to-[#38BDF8] es-order-toast-progress',
      style: {
        animationDuration: `${safeDuration}ms`,
      },
    });

    const card = el(
      'div',
      {
        dir: isAr ? 'rtl' : 'ltr',
        className:
          'relative overflow-hidden rounded-2xl border border-sky-200/90 dark:border-sky-500/35 bg-white/95 dark:bg-[#0B1220]/95 backdrop-blur-md shadow-[0_14px_34px_-10px_rgba(2,132,199,0.35)] dark:shadow-[0_16px_38px_-10px_rgba(0,0,0,0.85)] px-4 py-3 flex items-center gap-3 opacity-0 -translate-y-3 scale-95 transition-all duration-300 ease-out',
      },
      el(
        'div',
        {
          className:
            'w-9 h-9 rounded-xl bg-gradient-to-br from-[#0284C7] to-[#0EA5E9] text-white flex items-center justify-center shrink-0 shadow-xs',
        },
        svgIcon('send', 'w-4 h-4')
      ),
      el(
        'div',
        { className: 'min-w-0 flex-1' },
        el('p', {
          className: 'text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-snug',
          text: titleText,
        }),
        el('p', {
          className: 'text-[11px] text-slate-500 dark:text-slate-300 truncate mt-0.5',
          text: subText,
        })
      ),
      el(
        'div',
        {
          className:
            'absolute inset-x-0 bottom-0 h-[3px] bg-sky-100/80 dark:bg-slate-800/80 overflow-hidden',
        },
        progressFill
      )
    );

    const host = el(
      'div',
      {
        id: 'es-order-dispatch-toast-host',
        role: 'status',
        'aria-live': 'polite',
        className:
          'fixed top-4 left-1/2 -translate-x-1/2 z-[70] w-[calc(100%-2rem)] max-w-sm pointer-events-none select-none',
      },
      card
    );

    document.body.appendChild(host);
    activeHostEl = host;
    activeCardEl = card;

    enterRafId = window.requestAnimationFrame(() => {
      enterRafId = null;
      if (seq !== toastSequence || !activeCardEl) return;
      activeCardEl.classList.remove('opacity-0', '-translate-y-3', 'scale-95');
      activeCardEl.classList.add('opacity-100', 'translate-y-0', 'scale-100');
    });

    hideTimerId = setTimeout(() => {
      hideTimerId = null;
      if (seq !== toastSequence || !activeCardEl) return;
      activeCardEl.classList.remove('opacity-100', 'translate-y-0', 'scale-100');
      activeCardEl.classList.add('opacity-0', '-translate-y-2', 'scale-95');

      removeTimerId = setTimeout(() => {
        removeTimerId = null;
        if (seq !== toastSequence) return;
        removeHostNode();
      }, EXIT_TRANSITION_MS);
    }, safeDuration);
  } catch {
    // Strictly non-blocking UI helper: never interrupt purchase execution
  }
}

/**
 * Displays a 2-second transient countdown toast when the same user attempts to
 * recharge the same package for the same target ID within the 40-second cooldown.
 * Shows live remaining seconds until 40 seconds elapse and auto-hides after 2000ms.
 */
export function showOrderCooldownToast({
  lang = 'ar',
  expiresAtMs = 0,
  remainingSeconds = 40,
  durationMs = COOLDOWN_TOAST_DURATION_MS,
} = {}) {
  try {
    if (typeof document === 'undefined' || !document.body) return;

    ensurePageHideCleanup();
    clearOrderDispatchedToast();

    const seq = toastSequence;
    const isAr = lang !== 'en';
    const targetExpiry =
      Number(expiresAtMs) > Date.now()
        ? Number(expiresAtMs)
        : Date.now() + Math.max(1, Number(remainingSeconds) || 40) * 1000;
    const safeDuration = Math.max(1200, Math.min(2500, Number(durationMs) || COOLDOWN_TOAST_DURATION_MS));

    const computeRemainingSec = () => Math.max(1, Math.ceil((targetExpiry - Date.now()) / 1000));

    const badgeSecEl = el('span', {
      dir: 'ltr',
      className:
        'inline-flex items-center justify-center min-w-[2.4rem] px-2 py-0.5 rounded-lg bg-amber-500 text-white font-mono-num text-xs font-extrabold shrink-0',
      text: `${computeRemainingSec()}s`,
    });

    const msgEl = el('p', {
      className: 'text-[11px] font-medium text-amber-800 dark:text-amber-200 mt-0.5 leading-snug',
      text: isAr
        ? `يرجى الانتظار ${computeRemainingSec()} ثانية لإعادة شحن نفس الباقة لنفس الأيدي`
        : `Wait ${computeRemainingSec()}s before recharging the same package for this ID`,
    });

    const updateText = () => {
      const rem = computeRemainingSec();
      badgeSecEl.textContent = `${rem}s`;
      msgEl.textContent = isAr
        ? `يرجى الانتظار ${rem} ثانية لإعادة شحن نفس الباقة لنفس الأيدي`
        : `Wait ${rem}s before recharging the same package for this ID`;
    };

    const progressFill = el('div', {
      className:
        'h-full w-full origin-start bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500 es-order-toast-progress',
      style: {
        animationDuration: `${safeDuration}ms`,
      },
    });

    const card = el(
      'div',
      {
        dir: isAr ? 'rtl' : 'ltr',
        className:
          'relative overflow-hidden rounded-2xl border border-amber-300 dark:border-amber-600/60 bg-amber-50/95 dark:bg-[#1A1308]/95 backdrop-blur-md shadow-[0_14px_34px_-10px_rgba(245,158,11,0.35)] dark:shadow-[0_16px_38px_-10px_rgba(0,0,0,0.85)] px-4 py-3 flex items-center gap-3 opacity-0 -translate-y-3 scale-95 transition-all duration-200 ease-out',
      },
      el(
        'div',
        {
          className:
            'w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0',
        },
        svgIcon('clock', 'w-4 h-4')
      ),
      el(
        'div',
        { className: 'min-w-0 flex-1' },
        el(
          'div',
          { className: 'flex items-center justify-between gap-2' },
          el('p', {
            className: 'text-xs font-bold text-amber-950 dark:text-amber-100 leading-snug truncate',
            text: t(lang, 'orderCooldownTitle'),
          }),
          badgeSecEl
        ),
        msgEl
      ),
      el(
        'div',
        {
          className:
            'absolute inset-x-0 bottom-0 h-[3px] bg-amber-200/70 dark:bg-amber-950/70 overflow-hidden',
        },
        progressFill
      )
    );

    const host = el(
      'div',
      {
        id: 'es-order-dispatch-toast-host',
        role: 'alert',
        'aria-live': 'assertive',
        className:
          'fixed top-4 left-1/2 -translate-x-1/2 z-[75] w-[calc(100%-2rem)] max-w-sm pointer-events-none select-none',
      },
      card
    );

    document.body.appendChild(host);
    activeHostEl = host;
    activeCardEl = card;

    enterRafId = window.requestAnimationFrame(() => {
      enterRafId = null;
      if (seq !== toastSequence || !activeCardEl) return;
      activeCardEl.classList.remove('opacity-0', '-translate-y-3', 'scale-95');
      activeCardEl.classList.add('opacity-100', 'translate-y-0', 'scale-100');
    });

    countdownTickId = setInterval(() => {
      if (seq !== toastSequence || !activeCardEl) {
        if (countdownTickId !== null) {
          clearInterval(countdownTickId);
          countdownTickId = null;
        }
        return;
      }
      updateText();
    }, 250);

    hideTimerId = setTimeout(() => {
      hideTimerId = null;
      if (countdownTickId !== null) {
        clearInterval(countdownTickId);
        countdownTickId = null;
      }
      if (seq !== toastSequence || !activeCardEl) return;
      activeCardEl.classList.remove('opacity-100', 'translate-y-0', 'scale-100');
      activeCardEl.classList.add('opacity-0', '-translate-y-2', 'scale-95');

      removeTimerId = setTimeout(() => {
        removeTimerId = null;
        if (seq !== toastSequence) return;
        removeHostNode();
      }, EXIT_TRANSITION_MS);
    }, safeDuration);
  } catch {
    // Non-blocking toast fallback
  }
}
