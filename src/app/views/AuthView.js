import { renderJosefCardSpinnerSvg } from '../components/Spinner.js';
import { findMatchingCountries, resolveCountryExact } from '../countries.js';
import { el, isSafeImagePreviewUrl } from '../dom.js';
import { t } from '../i18n.js';
import { brandMark, svgIcon } from '../icons.js';
import { resolveFastMediaUrl } from '../media.js';
import {
  DEFAULT_GOOGLE_CLIENT_ID,
  ENV_VITE_GOOGLE_CLIENT_ID,
  apiFetch,
  getCachedSiteLogoUrl,
  navigate,
  setState,
  state,
  toggleLanguage,
  toggleTheme,
} from '../state.js';
import { DEFAULT_LOGO_URL } from '../themeConfig.js';

let pending2faChallenge = null;
let googleCompletionState = null;
let gsiLoadPromise = null;
let authLastMode = null;

const authDraft = {
  full_name: '',
  identifier: '',
  email: '',
  country: '',
  dial_code: '',
  phone: '',
  password: '',
  referral_code: '',
  two_fa: '',
};

let authErrorState = {
  text: '',
  showRegisterCta: false,
  showLoginCta: false,
  loginPrefill: '',
};

function normalizeAuthDigitsClient(raw) {
  return String(raw || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function clearAuthTransientState(clearInputs = false) {
  authErrorState = { text: '', showRegisterCta: false, showLoginCta: false, loginPrefill: '' };
  authDraft.password = '';
  authDraft.two_fa = '';
  if (clearInputs) {
    authDraft.full_name = '';
    authDraft.identifier = '';
    authDraft.email = '';
    authDraft.country = '';
    authDraft.dial_code = '';
    authDraft.phone = '';
    authDraft.referral_code = '';
  }
}

function loadGoogleGsiScript() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window unavailable'));
  }
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gsiLoadPromise) {
    return gsiLoadPromise;
  }
  gsiLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-es-gsi="1"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => {
        gsiLoadPromise = null;
        reject(new Error('Failed to load Google Identity Services'));
      }, { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.esGsi = '1';
    script.onload = () => resolve();
    script.onerror = () => {
      gsiLoadPromise = null;
      reject(new Error('Failed to load Google Identity Services'));
    };
    document.head.appendChild(script);
  });
  return gsiLoadPromise;
}

function googleLogoSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'w-4 h-4 shrink-0');
  svg.setAttribute('aria-hidden', 'true');
  const paths = [
    ['#4285F4', 'M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97z'],
    ['#34A853', 'M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z'],
    ['#FBBC05', 'M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z'],
    ['#EA4335', 'M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z'],
  ];
  for (const [fill, d] of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('fill', fill);
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function createCountryPhoneWidget({ lang, initialCountry = '', initialDialCode = '', initialPhone = '', onDraftChange = null }) {
  const isAr = lang === 'ar';
  let selectedCountry = resolveCountryExact(initialCountry);
  let selectedDialCode = selectedCountry?.dial_code || (initialDialCode || '');
  let localInitialPhone = String(initialPhone || '');
  if (selectedDialCode && localInitialPhone.startsWith(selectedDialCode)) {
    localInitialPhone = localInitialPhone.slice(selectedDialCode.length);
  }

  const countryInput = el('input', {
    type: 'text',
    required: true,
    autocomplete: 'country-name',
    value: selectedCountry
      ? isAr
        ? selectedCountry.name_ar
        : selectedCountry.name_en
      : initialCountry || '',
    placeholder: t(lang, 'countryPlaceholder'),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 pe-9 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
  });

  const dialCodeInput = el('input', {
    type: 'text',
    dir: 'ltr',
    readOnly: true,
    tabIndex: -1,
    value: selectedDialCode,
    placeholder: '+---',
    'aria-label': t(lang, 'dialCodeLabel'),
    className:
      'w-full text-center rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#111827] px-2.5 py-2.5 text-sm font-bold font-mono-num text-[#0284C7] dark:text-[#38BDF8] select-none cursor-default focus:outline-none',
  });

  const phoneInput = el('input', {
    type: 'tel',
    dir: 'ltr',
    required: true,
    inputMode: 'numeric',
    autocomplete: 'tel-national',
    value: localInitialPhone,
    placeholder: t(lang, 'localPhonePlaceholder'),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
  });

  const emitDraft = () => {
    if (typeof onDraftChange === 'function') {
      onDraftChange({
        country: countryInput.value,
        dial_code: selectedDialCode,
        phone: phoneInput.value,
      });
    }
  };

  phoneInput.addEventListener('input', emitDraft);

  const dropdownList = el('div', {
    className:
      'hidden absolute z-30 start-0 end-0 top-full mt-1.5 max-h-52 overflow-y-auto rounded-xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-xl divide-y divide-sky-100 dark:divide-slate-800',
  });

  const applyCountry = (countryObj, updateInputText = true) => {
    selectedCountry = countryObj || null;
    selectedDialCode = countryObj ? countryObj.dial_code : '';
    dialCodeInput.value = selectedDialCode;
    if (countryObj && updateInputText) {
      countryInput.value = isAr ? countryObj.name_ar : countryObj.name_en;
    }
    emitDraft();
  };

  const renderDropdown = () => {
    const matches = findMatchingCountries(countryInput.value);
    if (!matches.length) {
      dropdownList.replaceChildren(
        el('div', {
          className: 'px-3.5 py-2.5 text-xs text-slate-500 dark:text-slate-400 text-center',
          text: isAr ? 'لا توجد دولة مطابقة' : 'No matching country found',
        })
      );
      return;
    }

    dropdownList.replaceChildren(
      ...matches.map((c) =>
        el(
          'button',
          {
            type: 'button',
            className:
              'w-full flex items-center justify-between gap-2 px-3.5 py-2 text-start text-xs hover:bg-sky-50 dark:hover:bg-[#1F2937] text-slate-800 dark:text-white transition-colors cursor-pointer',
            onMouseDown: (e) => {
              e.preventDefault();
              applyCountry(c, true);
              dropdownList.classList.add('hidden');
              phoneInput.focus();
            },
          },
          el('span', {
            className: 'font-semibold truncate',
            text: isAr ? `${c.name_ar} (${c.name_en})` : `${c.name_en} (${c.name_ar})`,
          }),
          el('span', {
            dir: 'ltr',
            className:
              'font-mono-num text-[11px] font-bold px-2 py-0.5 rounded-md bg-sky-50 dark:bg-[#0B0F17] text-[#0284C7] dark:text-[#38BDF8] shrink-0',
            text: c.dial_code,
          })
        )
      )
    );
  };

  countryInput.addEventListener('focus', () => {
    renderDropdown();
    dropdownList.classList.remove('hidden');
  });

  countryInput.addEventListener('input', () => {
    const exact = resolveCountryExact(countryInput.value);
    if (exact) {
      applyCountry(exact, false);
    } else {
      selectedCountry = null;
      selectedDialCode = '';
      dialCodeInput.value = '';
      emitDraft();
    }
    renderDropdown();
    dropdownList.classList.remove('hidden');
  });

  countryInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !dropdownList.classList.contains('hidden')) {
      const matches = findMatchingCountries(countryInput.value);
      if (matches.length > 0) {
        e.preventDefault();
        applyCountry(matches[0], true);
        dropdownList.classList.add('hidden');
        phoneInput.focus();
      }
    }
  });

  countryInput.addEventListener('blur', () => {
    setTimeout(() => {
      dropdownList.classList.add('hidden');
      if (!selectedCountry && countryInput.value.trim()) {
        const exact = resolveCountryExact(countryInput.value);
        if (exact) {
          applyCountry(exact, true);
        } else {
          const matches = findMatchingCountries(countryInput.value);
          if (matches.length === 1) {
            applyCountry(matches[0], true);
          }
        }
      }
    }, 140);
  });

  const chevronBtn = el(
    'button',
    {
      type: 'button',
      tabIndex: -1,
      className:
        'absolute inset-y-0 end-0 flex items-center px-3 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer',
      onMouseDown: (e) => {
        e.preventDefault();
        if (dropdownList.classList.contains('hidden')) {
          renderDropdown();
          dropdownList.classList.remove('hidden');
          countryInput.focus();
        } else {
          dropdownList.classList.add('hidden');
        }
      },
    },
    svgIcon('chevron-down', 'w-4 h-4')
  );

  const container = el(
    'div',
    { className: 'space-y-3' },
    // Country Field
    el(
      'div',
      { className: 'space-y-1.5 relative' },
      el('label', {
        className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
        text: t(lang, 'countryLabel'),
      }),
      el('div', { className: 'relative' }, countryInput, chevronBtn),
      dropdownList,
      el('p', {
        className: 'text-[11px] text-slate-500 dark:text-slate-400',
        text: t(lang, 'countryHint'),
      })
    ),
    // Auto Dial Code (ReadOnly) + Phone Number beside each other cleanly
    el(
      'div',
      { className: 'grid grid-cols-12 gap-2.5 items-start', dir: 'ltr' },
      el(
        'div',
        { className: 'col-span-4 space-y-1.5' },
        el('label', {
          className: `block text-xs font-semibold text-slate-700 dark:text-slate-300 ${isAr ? 'text-right' : 'text-left'}`,
          text: t(lang, 'dialCodeLabel'),
        }),
        dialCodeInput
      ),
      el(
        'div',
        { className: 'col-span-8 space-y-1.5' },
        el('label', {
          className: `block text-xs font-semibold text-slate-700 dark:text-slate-300 ${isAr ? 'text-right' : 'text-left'}`,
          text: t(lang, 'localPhoneLabel'),
        }),
        phoneInput
      )
    )
  );

  const getValues = () => {
    const typedCountry = countryInput.value.trim();
    const resolved = selectedCountry || resolveCountryExact(typedCountry);
    const dialCode = resolved?.dial_code || selectedDialCode || '';
    const countryName = resolved
      ? isAr
        ? resolved.name_ar
        : resolved.name_en
      : typedCountry;

    let digits = normalizeAuthDigitsClient(phoneInput.value).trim().replace(/[\s()-]/g, '');
    if (digits.startsWith('00')) {
      digits = `+${digits.slice(2)}`;
    }
    if (dialCode && digits.startsWith(dialCode)) {
      digits = digits.slice(dialCode.length);
    } else if (dialCode && digits.startsWith(dialCode.slice(1)) && digits.length > dialCode.length + 5) {
      digits = digits.slice(dialCode.length - 1);
    }
    digits = digits.replace(/^\+/, '').replace(/^0+/, '');
    const fullPhone = dialCode && digits ? `${dialCode}${digits}` : '';

    return {
      validCountry: Boolean(countryName && /^\+\d{1,4}$/.test(dialCode)),
      country: countryName,
      dial_code: dialCode,
      localDigits: digits,
      phone: fullPhone,
    };
  };

  return {
    el: container,
    getValues,
    focusPhone: () => phoneInput.focus(),
  };
}

export function renderAuthView(mode = 'register') {
  const { lang, theme, settings } = state;
  const resolvedMode = mode === 'login' ? 'login' : 'register';
  const isRegister = resolvedMode === 'register';
  const isAr = lang === 'ar';
  const rawLogo = settings?.site_logo_url || getCachedSiteLogoUrl() || DEFAULT_LOGO_URL;
  const logoUrl =
    rawLogo && isSafeImagePreviewUrl(rawLogo)
      ? resolveFastMediaUrl(rawLogo, settings)
      : DEFAULT_LOGO_URL;

  if (authLastMode !== resolvedMode) {
    authLastMode = resolvedMode;
    authErrorState = { text: '', showRegisterCta: false, showLoginCta: false, loginPrefill: '' };
    authDraft.password = '';
    authDraft.two_fa = '';
  }

  if (isRegister && pending2faChallenge) {
    pending2faChallenge = null;
  }

  let showPassword = false;
  let googleBusy = false;
  let formBusy = false;

  const errorBox = el('div', {
    className:
      'hidden rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300',
  });

  const passwordInput = el('input', {
    type: 'password',
    required: true,
    value: authDraft.password,
    autocomplete: isRegister ? 'new-password' : 'current-password',
    placeholder: t(lang, 'passwordPlaceholder'),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 pe-11 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
    onInput: (e) => {
      authDraft.password = e.target.value;
    },
  });

  const eyeBtn = el(
    'button',
    {
      type: 'button',
      className:
        'absolute inset-y-0 end-0 flex items-center px-3 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer',
      'aria-label': t(lang, 'showPassword'),
      onClick: () => {
        showPassword = !showPassword;
        passwordInput.type = showPassword ? 'text' : 'password';
        eyeBtn.setAttribute(
          'aria-label',
          showPassword ? t(lang, 'hidePassword') : t(lang, 'showPassword')
        );
        eyeBtn.replaceChildren(svgIcon(showPassword ? 'eye-off' : 'eye', 'w-4 h-4'));
      },
    },
    svgIcon('eye', 'w-4 h-4')
  );

  const identifierInput = el('input', {
    type: 'text',
    required: true,
    value: authDraft.identifier,
    autocomplete: 'username',
    placeholder: isRegister
      ? isAr
        ? 'مثال: ahmed_store'
        : 'e.g. ahmed_store'
      : t(lang, 'usernamePlaceholder'),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
    onInput: (e) => {
      authDraft.identifier = e.target.value;
    },
  });

  const fullNameInput = el('input', {
    type: 'text',
    required: true,
    value: authDraft.full_name,
    placeholder: isAr ? 'الاسم الكامل' : 'Full name',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
    onInput: (e) => {
      authDraft.full_name = e.target.value;
    },
  });

  const emailInput = el('input', {
    type: 'email',
    required: true,
    value: authDraft.email,
    autocomplete: 'email',
    placeholder: 'name@example.com',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
    onInput: (e) => {
      authDraft.email = e.target.value;
    },
  });

  const countryPhoneWidget =
    isRegister || googleCompletionState
      ? createCountryPhoneWidget({
          lang,
          initialCountry: googleCompletionState?.profile?.existing_country || authDraft.country,
          initialDialCode: googleCompletionState?.profile?.existing_dial_code || authDraft.dial_code,
          initialPhone: googleCompletionState?.profile?.existing_phone || authDraft.phone,
          onDraftChange: ({ country, dial_code, phone }) => {
            authDraft.country = country;
            authDraft.dial_code = dial_code;
            authDraft.phone = phone;
          },
        })
      : null;

  const refParam = new URLSearchParams(window.location.search).get('ref') || '';
  if (!authDraft.referral_code && refParam) {
    authDraft.referral_code = refParam;
  }
  const referralInput = el('input', {
    type: 'text',
    value: authDraft.referral_code,
    placeholder: isAr ? 'كود الإحالة (اختياري)' : 'Referral Code (Optional)',
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm font-mono-num text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
    onInput: (e) => {
      authDraft.referral_code = e.target.value;
    },
  });

  const twoFaInput = el('input', {
    type: 'text',
    dir: 'ltr',
    required: true,
    maxLength: 6,
    inputMode: 'numeric',
    value: authDraft.two_fa,
    placeholder: '000000',
    className:
      'w-full text-center tracking-[0.35em] rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-4 py-3 text-lg font-bold font-mono-num text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]',
    onInput: (e) => {
      authDraft.two_fa = e.target.value;
    },
  });

  // 3D Back-Face Welcome Card dynamic elements
  const backGreetingHeading = el('h2', {
    className: 'text-2xl font-extrabold tracking-tight text-white',
    text: t(lang, 'welcomeBackTitle'),
  });
  const backUserNameBadge = el('p', {
    className: 'text-sm font-bold text-[#7DD3FC] dark:text-[#38BDF8]',
    text: '',
  });
  const backSubtitleText = el('p', {
    className: 'text-xs text-sky-100 dark:text-slate-300',
    text: t(lang, 'welcomeBackSubtitle'),
  });

  const backFace = el(
    'div',
    {
      className:
        'es-flip-face es-flip-face-back es-sky-auth-back rounded-2xl p-8 min-h-[360px] flex flex-col items-center justify-center text-center space-y-6',
    },
    renderJosefCardSpinnerSvg({ logoUrl, sizePx: 108 }),
    el(
      'div',
      { className: 'space-y-2' },
      backGreetingHeading,
      backUserNameBadge,
      backSubtitleText
    ),
    el('span', {
      className:
        'inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-sky-200/90 dark:text-sky-200/80',
      text: state.settings?.store_name || 'JOZEF CARD',
    })
  );

  let flipCardEl = null;

  const setError = (msg, { showRegisterCta = false, showLoginCta = false, loginPrefill = '' } = {}) => {
    authErrorState = {
      text: msg || '',
      showRegisterCta: Boolean(showRegisterCta),
      showLoginCta: Boolean(showLoginCta),
      loginPrefill: String(loginPrefill || ''),
    };
    errorBox.replaceChildren();
    if (authErrorState.text) {
      errorBox.appendChild(
        el(
          'div',
          { className: 'flex flex-wrap items-center justify-between gap-2' },
          el('span', { className: 'leading-relaxed', text: authErrorState.text }),
          authErrorState.showRegisterCta
            ? el('button', {
                type: 'button',
                className:
                  'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-bold cursor-pointer transition-colors shrink-0',
                text: isAr ? 'إنشاء حساب الآن' : 'Create Account Now',
                onClick: () => {
                  const typed = identifierInput.value.trim();
                  if (typed.includes('@') && !authDraft.email) {
                    authDraft.email = typed;
                  } else if (typed && !/^\+?\d+$/.test(typed) && typed.length >= 3) {
                    authDraft.identifier = typed;
                  }
                  authErrorState = { text: '', showRegisterCta: false, showLoginCta: false, loginPrefill: '' };
                  navigate('register');
                },
              })
            : authErrorState.showLoginCta
              ? el('button', {
                  type: 'button',
                  className:
                    'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0284C7] hover:bg-[#0EA5E9] text-white text-[11px] font-bold cursor-pointer transition-colors shrink-0',
                  text: isAr ? 'تسجيل الدخول الآن' : 'Sign In Now',
                  onClick: () => {
                    if (authErrorState.loginPrefill) {
                      authDraft.identifier = authErrorState.loginPrefill;
                    }
                    authErrorState = { text: '', showRegisterCta: false, showLoginCta: false, loginPrefill: '' };
                    navigate('login');
                  },
                })
              : null
        )
      );
      errorBox.classList.remove('hidden');
    } else {
      errorBox.classList.add('hidden');
    }
  };

  if (authErrorState.text) {
    setError(authErrorState.text, authErrorState);
  }

  const primarySubmitDefaultText = pending2faChallenge
    ? isAr
      ? 'تحقق وتسجيل الدخول'
      : 'Verify & Sign In'
    : googleCompletionState
      ? t(lang, 'googleCompleteBtn')
      : isRegister
        ? t(lang, 'registerButton')
        : t(lang, 'loginButton');

  const submitBtnEl = el('button', {
    type: 'submit',
    className:
      'w-full py-3 px-4 rounded-xl bg-gradient-to-r from-[#0EA5E9] to-[#38BDF8] hover:from-[#0284C7] hover:to-[#0EA5E9] disabled:opacity-65 disabled:cursor-wait text-white text-sm font-semibold transition-all shadow-sm shadow-sky-600/25 cursor-pointer',
    text: primarySubmitDefaultText,
  });

  const setSubmitting = (busy) => {
    formBusy = busy;
    submitBtnEl.disabled = busy;
    submitBtnEl.textContent = busy
      ? isAr
        ? isRegister && !pending2faChallenge
          ? 'جاري إنشاء الحساب...'
          : 'جاري تسجيل الدخول...'
        : 'Please wait...'
      : primarySubmitDefaultText;
  };

  const completeLoginSession = async (res) => {
    pending2faChallenge = null;
    googleCompletionState = null;
    clearAuthTransientState(true);

    const displayName =
      res.user?.full_name || res.user?.username || res.user?.email || '';
    backUserNameBadge.textContent = displayName
      ? isAr
        ? `مرحباً بك يا ${displayName}`
        : `Welcome, ${displayName}`
      : '';

    Object.assign(state, {
      authToken: res.token,
      user: res.user,
      currency: res.user?.preferred_currency || state.currency,
      initialized: true,
      loadingCount: 0,
      selectedCategoryId: null,
      selectedSubcategoryId: null,
      selectedProduct: null,
    });

    const prefetchPromise = Promise.all([
      apiFetch('/api/products', { silent: true }).catch(() => null),
      apiFetch('/api/bootstrap', { silent: true }).catch(() => null),
    ]);

    if (flipCardEl && flipCardEl.isConnected) {
      flipCardEl.classList.add('is-flipped');
      await new Promise((resolve) => setTimeout(resolve, 950));
    }

    setSubmitting(false);
    setGoogleBusy(false);

    if (state.authToken !== res.token) return;

    await navigate('store', { categoryId: null, subcategoryId: null, product: null });

    prefetchPromise
      .then(([prodData, bootData]) => {
        if (!state.authToken || state.authToken !== res.token) return;
        const patch = {};
        if (prodData?.products) patch.products = prodData.products;
        if (bootData?.user) patch.user = bootData.user;
        if (bootData?.unread_notifications_count !== undefined) {
          patch.unreadNotificationsCount = bootData.unread_notifications_count;
        }
        if (bootData?.user?.preferred_currency) {
          patch.currency = bootData.user.preferred_currency;
        }
        if (Object.keys(patch).length > 0) {
          setState(patch);
        }
      })
      .catch(() => null);
  };

  const googleBtnLabelEl = el('span', { text: t(lang, 'googleLoginBtn') });
  let googleBtnEl = null;

  const setGoogleBusy = (busy) => {
    googleBusy = busy;
    if (googleBtnEl) {
      googleBtnEl.disabled = busy;
    }
    googleBtnLabelEl.textContent = busy
      ? isAr
        ? 'جاري الاتصال بحساب Google...'
        : 'Connecting with Google...'
      : t(lang, 'googleLoginBtn');
  };

  const handleGoogleSignIn = async () => {
    if (googleBusy || formBusy) return;
    setError('');
    const clientId = String(
      ENV_VITE_GOOGLE_CLIENT_ID || state.settings?.google_client_id || DEFAULT_GOOGLE_CLIENT_ID
    ).trim();
    if (!clientId) {
      setError(t(lang, 'googleMissingConfig'));
      return;
    }

    setGoogleBusy(true);
    try {
      await loadGoogleGsiScript();
      const oauth2 = window.google?.accounts?.oauth2;
      if (!oauth2) {
        throw new Error(
          isAr ? 'خدمة Google غير متوفرة حالياً' : 'Google Sign-In service unavailable'
        );
      }

      const accessToken = await new Promise((resolve, reject) => {
        const client = oauth2.initTokenClient({
          client_id: clientId,
          scope: 'openid email profile',
          callback: (resp) => {
            if (resp?.error) {
              reject(new Error(resp.error_description || resp.error));
            } else if (resp?.access_token) {
              resolve(resp.access_token);
            } else {
              reject(new Error(isAr ? 'تم إلغاء تسجيل الدخول عبر Google' : 'Google sign-in cancelled'));
            }
          },
          error_callback: (err) => {
            reject(
              new Error(
                err?.message || (isAr ? 'تعذر فتح نافذة Google' : 'Unable to open Google popup')
              )
            );
          },
        });
        client.requestAccessToken({ prompt: 'select_account' });
      });

      const res = await apiFetch('/api/auth/google', {
        method: 'POST',
        silent: true,
        body: { access_token: accessToken, mode: isRegister ? 'register' : 'login' },
      });

      if (res.requires_2fa && res.challenge_token) {
        pending2faChallenge = {
          challenge_token: res.challenge_token,
          methods: res.methods || { totp: true, pin: true },
        };
        setGoogleBusy(false);
        setState({});
        return;
      }

      if (res.needs_profile && res.google_pending_token) {
        authErrorState = { text: '', showRegisterCta: false, showLoginCta: false, loginPrefill: '' };
        authDraft.country = res.profile?.existing_country || '';
        authDraft.dial_code = res.profile?.existing_dial_code || '';
        authDraft.phone = res.profile?.existing_phone || '';
        googleCompletionState = {
          pending_token: res.google_pending_token,
          profile: res.profile || {},
        };
        setGoogleBusy(false);
        setState({});
        return;
      }

      await completeLoginSession(res);
    } catch (err) {
      setGoogleBusy(false);
      const needsRegisterCta =
        !isRegister &&
        (err?.code === 'ACCOUNT_NOT_FOUND' ||
          err?.status === 404 ||
          String(err?.message || '').includes('أنشئ حساباً أولاً'));
      setError(err.message, { showRegisterCta: needsRegisterCta });
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (formBusy) return;
    setError('');
    setSubmitting(true);
    try {
      if (pending2faChallenge) {
        const res = await apiFetch('/api/auth/verify-2fa', {
          method: 'POST',
          silent: true,
          body: {
            challenge_token: pending2faChallenge.challenge_token,
            code: normalizeAuthDigitsClient(twoFaInput.value).trim(),
          },
        });
        await completeLoginSession(res);
      } else if (googleCompletionState && countryPhoneWidget) {
        const cp = countryPhoneWidget.getValues();
        if (!cp.validCountry) {
          setError(t(lang, 'countryRequiredError'));
          setSubmitting(false);
          return;
        }
        if (!/^\+\d{7,16}$/.test(cp.phone)) {
          setError(t(lang, 'phoneHint'));
          setSubmitting(false);
          return;
        }
        const res = await apiFetch('/api/auth/google/complete', {
          method: 'POST',
          silent: true,
          body: {
            google_pending_token: googleCompletionState.pending_token,
            country: cp.country,
            dial_code: cp.dial_code,
            phone: cp.phone,
            referral_code: referralInput.value.trim(),
          },
        });
        if (res.requires_2fa && res.challenge_token) {
          googleCompletionState = null;
          pending2faChallenge = {
            challenge_token: res.challenge_token,
            methods: res.methods || { totp: true, pin: true },
          };
          setSubmitting(false);
          setState({});
          return;
        }
        await completeLoginSession(res);
      } else if (isRegister && countryPhoneWidget) {
        const cp = countryPhoneWidget.getValues();
        if (!cp.validCountry) {
          setError(t(lang, 'countryRequiredError'));
          setSubmitting(false);
          return;
        }
        if (!/^\+\d{7,16}$/.test(cp.phone)) {
          setError(t(lang, 'phoneHint'));
          setSubmitting(false);
          return;
        }
        const res = await apiFetch('/api/auth/register', {
          method: 'POST',
          silent: true,
          body: {
            full_name: fullNameInput.value.trim(),
            username: identifierInput.value.trim(),
            email: emailInput.value.trim(),
            country: cp.country,
            dial_code: cp.dial_code,
            phone: cp.phone,
            password: passwordInput.value,
            referral_code: referralInput.value.trim(),
          },
        });
        await completeLoginSession(res);
      } else {
        const res = await apiFetch('/api/auth/login', {
          method: 'POST',
          silent: true,
          body: {
            identifier: normalizeAuthDigitsClient(identifierInput.value).trim(),
            password: passwordInput.value,
          },
        });
        if (res.requires_2fa && res.challenge_token) {
          pending2faChallenge = {
            challenge_token: res.challenge_token,
            methods: res.methods || { totp: true, pin: true },
          };
          setSubmitting(false);
          setState({});
          return;
        }
        await completeLoginSession(res);
      }
    } catch (err) {
      setSubmitting(false);
      const needsRegisterCta =
        !isRegister &&
        (err?.code === 'ACCOUNT_NOT_FOUND' ||
          err?.status === 404 ||
          String(err?.message || '').includes('أنشئ حساباً أولاً'));
      const isConflictExisting =
        isRegister &&
        err?.status === 409 &&
        (err?.code === 'EMAIL_EXISTS' || err?.code === 'PHONE_EXISTS');
      const prefill =
        err?.code === 'EMAIL_EXISTS'
          ? emailInput.value.trim()
          : err?.code === 'PHONE_EXISTS' && countryPhoneWidget
            ? countryPhoneWidget.getValues().phone
            : '';
      setError(err.message, {
        showRegisterCta: needsRegisterCta,
        showLoginCta: isConflictExisting,
        loginPrefill: prefill,
      });
    }
  };

  const headingText = pending2faChallenge
    ? isAr
      ? 'التحقق بخطوتين (2FA)'
      : 'Two-Factor Verification'
    : googleCompletionState
      ? t(lang, 'googleCompleteTitle')
      : isRegister
        ? t(lang, 'registerTitle')
        : t(lang, 'loginTitle');

  const subtitleText = pending2faChallenge
    ? isAr
      ? `أدخل ${pending2faChallenge.methods.totp ? 'كود Google Authenticator (6 أرقام)' : ''}${pending2faChallenge.methods.totp && pending2faChallenge.methods.pin ? ' أو ' : ''}${pending2faChallenge.methods.pin ? 'رمز PIN (4 أرقام)' : ''}`
      : 'Enter your 2FA Authenticator code or 4-digit PIN'
    : googleCompletionState
      ? t(lang, 'googleCompleteSubtitle')
      : isRegister
        ? t(lang, 'registerSubtitle')
        : t(lang, 'loginSubtitle');

  if (!pending2faChallenge && !googleCompletionState) {
    googleBtnEl = el(
      'button',
      {
        type: 'button',
        onClick: handleGoogleSignIn,
        className:
          'w-full flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-sky-50 dark:hover:bg-[#1F2937] disabled:opacity-65 disabled:cursor-wait text-slate-800 dark:text-white text-xs font-semibold transition-colors shadow-xs cursor-pointer',
      },
      googleLogoSvg(),
      googleBtnLabelEl
    );
  }

  const googleBtn =
    !pending2faChallenge && !googleCompletionState
      ? el(
          'div',
          { className: 'space-y-3 pt-1' },
          el(
            'div',
            { className: 'relative flex items-center justify-center' },
            el('div', { className: 'w-full border-t border-sky-200 dark:border-slate-800' }),
            el('span', {
              className:
                'relative px-3 text-[11px] font-medium text-slate-500 dark:text-slate-400 bg-white dark:bg-[#111827] rounded',
              text: t(lang, 'orDivider'),
            })
          ),
          googleBtnEl
        )
      : null;

  const modeTabs =
    !pending2faChallenge && !googleCompletionState
      ? el(
          'div',
          {
            className:
              'grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800',
          },
          el('button', {
            type: 'button',
            className: `py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              isRegister
                ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`,
            text: t(lang, 'registerTitle'),
            onClick: () => {
              if (!isRegister) {
                pending2faChallenge = null;
                googleCompletionState = null;
                authErrorState = { text: '', showRegisterCta: false, showLoginCta: false, loginPrefill: '' };
                navigate('register');
              }
            },
          }),
          el('button', {
            type: 'button',
            className: `py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              !isRegister
                ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`,
            text: t(lang, 'loginTitle'),
            onClick: () => {
              if (isRegister) {
                pending2faChallenge = null;
                googleCompletionState = null;
                authErrorState = { text: '', showRegisterCta: false, showLoginCta: false, loginPrefill: '' };
                navigate('login');
              }
            },
          })
        )
      : null;

  const frontFace = el(
    'div',
    {
      className: 'es-flip-face es-flip-face-front es-sky-auth-front rounded-2xl p-6 sm:p-8 space-y-5',
    },
    el(
      'div',
      { className: 'flex flex-col items-center text-center space-y-2.5' },
      logoUrl
        ? el(
            'div',
            {
              className:
                'w-16 h-16 rounded-2xl bg-sky-50 dark:bg-[#0B0F17] border border-sky-200 dark:border-slate-800 flex items-center justify-center overflow-hidden shadow-md',
            },
            el('img', {
              src: logoUrl,
              alt: state.settings?.store_name || 'JOZEF CARD',
              loading: 'eager',
              decoding: 'async',
              className: 'w-full h-full object-contain p-1',
            })
          )
        : el(
            'div',
            { className: 'w-16 h-16 flex items-center justify-center overflow-visible' },
            brandMark('w-16 h-16')
          ),
      el(
        'div',
        {},
        el('h1', {
          className: 'text-xl font-bold tracking-tight text-slate-900 dark:text-white',
          text: headingText,
        }),
        el('p', {
          className: 'text-xs text-slate-500 dark:text-slate-400 mt-1',
          text: subtitleText,
        })
      )
    ),

    modeTabs,

    errorBox,

    pending2faChallenge
      ? el(
          'form',
          { className: 'space-y-4', onSubmit: handleSubmit },
          el(
            'div',
            { className: 'space-y-1.5' },
            el('label', {
              className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
              text: isAr ? 'رمز التحقق الأمني' : 'Verification Code',
            }),
            twoFaInput
          ),
          submitBtnEl,
          el('button', {
            type: 'button',
            className:
              'w-full py-2.5 px-4 rounded-xl border border-sky-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-sky-50 dark:hover:bg-[#1F2937] cursor-pointer',
            text: isAr ? 'العودة لتسجيل الدخول' : 'Back to Sign In',
            onClick: () => {
              pending2faChallenge = null;
              setState({});
            },
          })
        )
      : googleCompletionState
        ? el(
            'form',
            { className: 'space-y-4', onSubmit: handleSubmit },
            el(
              'div',
              {
                className:
                  'rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50/70 dark:bg-[#0B0F17] px-3.5 py-2.5 flex items-center gap-3',
              },
              googleLogoSvg(),
              el(
                'div',
                { className: 'min-w-0' },
                el('p', {
                  className: 'text-xs font-bold text-slate-900 dark:text-white truncate',
                  text: googleCompletionState.profile?.full_name || 'Google Account',
                }),
                el('p', {
                  dir: 'ltr',
                  className: 'text-[11px] text-[#0284C7] dark:text-[#38BDF8] font-mono-num truncate',
                  text: googleCompletionState.profile?.email || '',
                })
              )
            ),
            countryPhoneWidget ? countryPhoneWidget.el : null,
            el(
              'div',
              { className: 'space-y-1.5' },
              el('label', {
                className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                text: isAr ? 'كود الإحالة (اختياري)' : 'Referral Code (Optional)',
              }),
              referralInput
            ),
            submitBtnEl,
            el('button', {
              type: 'button',
              className:
                'w-full py-2 px-4 rounded-xl border border-sky-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-sky-50 dark:hover:bg-[#1F2937] cursor-pointer',
              text: t(lang, 'googleBackToLogin'),
              onClick: () => {
                googleCompletionState = null;
                setState({});
              },
            })
          )
        : el(
            'form',
            { className: 'space-y-3.5', onSubmit: handleSubmit },
            isRegister
              ? el(
                  'div',
                  { className: 'space-y-1.5' },
                  el('label', {
                    className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                    text: t(lang, 'fullNameLabel'),
                  }),
                  fullNameInput
                )
              : null,

            el(
              'div',
              { className: 'space-y-1.5' },
              el('label', {
                className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                text: isRegister
                  ? t(lang, 'usernameLabel')
                  : isAr
                    ? 'البريد الإلكتروني أو رقم الهاتف أو اسم المستخدم'
                    : 'Email, Phone, or Username',
              }),
              identifierInput
            ),

            isRegister
              ? el(
                  'div',
                  { className: 'space-y-1.5' },
                  el('label', {
                    className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                    text: t(lang, 'emailLabel'),
                  }),
                  emailInput
                )
              : null,

            isRegister && countryPhoneWidget ? countryPhoneWidget.el : null,

            el(
              'div',
              { className: 'space-y-1.5' },
              el('label', {
                className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                text: t(lang, 'passwordLabel'),
              }),
              el('div', { className: 'relative' }, passwordInput, eyeBtn)
            ),

            isRegister
              ? el(
                  'div',
                  { className: 'space-y-1.5' },
                  el('label', {
                    className: 'block text-xs font-semibold text-slate-700 dark:text-slate-300',
                    text: isAr ? 'كود الإحالة (اختياري)' : 'Referral Code (Optional)',
                  }),
                  referralInput
                )
              : null,

            submitBtnEl,

            googleBtn
          ),

    // Navigation links below primary button
    el(
      'div',
      {
        className:
          'pt-3 border-t border-sky-100 dark:border-slate-800 flex flex-col items-center gap-2 text-center',
      },
      el('button', {
        type: 'button',
        className:
          'text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline cursor-pointer',
        text: t(lang, 'goToStoreLink'),
        onClick: () => navigate('store', { categoryId: null, product: null }),
      }),
      el('button', {
        type: 'button',
        className:
          'text-xs font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer',
        text: isRegister ? t(lang, 'alreadyHaveAccount') : t(lang, 'noAccountRegister'),
        onClick: () => {
          pending2faChallenge = null;
          googleCompletionState = null;
          authErrorState = { text: '', showRegisterCta: false };
          navigate(isRegister ? 'login' : 'register');
        },
      })
    )
  );

  flipCardEl = el('div', { className: 'es-flip-card' }, frontFace, backFace);

  return el(
    'div',
    {
      className:
        'min-h-screen flex flex-col items-center justify-center px-4 py-8 es-sky-shell',
    },
    el(
      'div',
      { className: 'w-full max-w-md flex items-center justify-end gap-2 mb-4' },
      el(
        'button',
        {
          type: 'button',
          className:
            'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-800 dark:text-white hover:bg-sky-50 dark:hover:bg-[#1F2937] cursor-pointer shadow-xs',
          onClick: toggleLanguage,
        },
        svgIcon('globe', 'w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8]'),
        el('span', { text: t(lang, 'langToggle') })
      ),
      el(
        'button',
        {
          type: 'button',
          className:
            'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs font-semibold text-slate-800 dark:text-white hover:bg-sky-50 dark:hover:bg-[#1F2937] cursor-pointer shadow-xs',
          onClick: toggleTheme,
        },
        svgIcon(theme === 'dark' ? 'sun' : 'moon', 'w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8]')
      )
    ),

    el('div', { className: 'w-full max-w-md es-flip-scene' }, flipCardEl)
  );
}
