import { renderBottomNav, renderFloatingSocialButton, renderTopHeader } from './components/HeaderAndNav.js';
import { renderModal, renderToast } from './components/Modals.js';
import { renderSidebar } from './components/Sidebar.js';
import { renderSpinnerOverlay } from './components/Spinner.js';
import { clearOrderDispatchedToast } from './components/TransientOrderToast.js';
import { clear, el } from './dom.js';
import { bootstrapApp, setState, state, subscribe } from './state.js';
import { renderAdminView } from './views/AdminView.js';
import { renderAuthView } from './views/AuthView.js';
import {
  renderCategoryView,
  renderProductOrderView,
  renderStorefrontHome,
} from './views/StorefrontView.js';
import {
  renderAgentsView,
  renderApiDocsNavbar,
  renderApiDocsView,
  renderNotificationsView,
  renderOrderDetailsView,
  renderOrdersView,
  renderPaymentsPageView,
  renderRechargeMethodView,
  renderRechargeView,
  renderReferralsView,
  renderWalletView,
} from './views/UserPagesView.js';

function renderCurrentRouteContent() {
  switch (state.route) {
    case 'category':
      return renderCategoryView();
    case 'product':
      return renderProductOrderView();
    case 'orders':
      return renderOrdersView();
    case 'order-details':
      return renderOrderDetailsView();
    case 'recharge':
      return renderRechargeView();
    case 'recharge-method':
      return renderRechargeMethodView();
    case 'wallet':
      return renderWalletView();
    case 'payments':
      return renderPaymentsPageView();
    case 'notifications':
      return renderNotificationsView();
    case 'agents':
      return renderAgentsView();
    case 'referrals':
      return renderReferralsView();
    case 'api-docs':
      return renderApiDocsView();
    case 'admin':
      return renderAdminView();
    case 'store':
    default:
      return renderStorefrontHome();
  }
}

function renderMaintenanceNotice() {
  const isAr = state.lang === 'ar';
  return el(
    'div',
    {
      className:
        'mx-auto max-w-lg my-12 rounded-2xl border border-sky-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] p-8 text-center space-y-4 shadow-sm',
    },
    el(
      'div',
      {
        className:
          'mx-auto w-14 h-14 rounded-2xl bg-sky-50 dark:bg-sky-500/15 text-[#0284C7] dark:text-[#38BDF8] border border-sky-200 dark:border-sky-800/40 flex items-center justify-center',
      },
      el('span', { className: 'text-2xl font-bold', text: '⚙' })
    ),
    el('h1', {
      className: 'text-xl font-bold text-slate-900 dark:text-white',
      text: isAr ? 'المتجر في وضع الصيانة حالياً' : 'Store Under Maintenance',
    }),
    el('p', {
      className: 'text-sm text-slate-600 dark:text-slate-300 leading-relaxed',
      text: isAr
        ? `نقوم حالياً بإجراء تحديثات لتحسين خدمات ${state.settings?.store_name || 'JOZEF CARD'}. يرجى العودة خلال دقائق.`
        : `We are currently performing scheduled maintenance on ${state.settings?.store_name || 'JOZEF CARD'}. Please check back shortly.`,
    }),
    !state.user
      ? el('button', {
          type: 'button',
          className:
            'px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer shadow-sm',
          text: isAr ? 'تسجيل دخول الإدارة' : 'Admin Sign In',
          onClick: () => setState({ route: 'login' }),
        })
      : null
  );
}

function renderRouteErrorNotice(err) {
  const isAr = state.lang !== 'en';
  console.error('Route render error:', err);
  return el(
    'div',
    {
      className:
        'mx-auto max-w-lg my-12 rounded-2xl border border-rose-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 text-center space-y-4 shadow-sm',
    },
    el('h1', {
      className: 'text-lg font-bold text-slate-900 dark:text-white',
      text: isAr ? 'تعذر عرض هذه الصفحة مؤقتاً' : 'Unable to display this page',
    }),
    el('p', {
      className: 'text-xs text-slate-600 dark:text-slate-300 leading-relaxed',
      text: isAr
        ? 'حدث خطأ غير متوقع أثناء تحميل العرض. يمكنك العودة إلى الصفحة الرئيسية.'
        : 'An unexpected error occurred while rendering this view.',
    }),
    el('button', {
      type: 'button',
      className:
        'px-4 py-2 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold cursor-pointer shadow-sm',
      text: isAr ? 'العودة للمتجر' : 'Back to Store',
      onClick: () => setState({ route: 'store' }),
    })
  );
}

let lastRenderedRoute = null;

function renderApp(root) {
  if (lastRenderedRoute !== null && lastRenderedRoute !== state.route) {
    clearOrderDispatchedToast();
  }
  lastRenderedRoute = state.route;
  clear(root);

  if (state.route === 'login' || state.route === 'register' || state.route === 'auth') {
    root.appendChild(renderAuthView(state.route === 'login' ? 'login' : 'register'));
  } else {
    const isMaintenance =
      state.settings?.maintenance_mode === '1' && state.user?.role !== 'admin';

    let mainContent;
    try {
      mainContent = isMaintenance ? renderMaintenanceNotice() : renderCurrentRouteContent();
    } catch (err) {
      mainContent = renderRouteErrorNotice(err);
    }

    let topNavbar;
    try {
      topNavbar = state.route === 'api-docs' ? renderApiDocsNavbar() : renderTopHeader();
    } catch (err) {
      console.error('Navbar render error:', err);
      topNavbar = renderTopHeader();
    }

    const shell = el(
      'div',
      {
        className: `min-h-screen w-full max-w-full overflow-x-hidden flex flex-col ${
          state.route === 'api-docs'
            ? 'es-sky-shell'
            : 'es-sky-shell'
        } pb-24 sm:pb-20`,
      },
      topNavbar,
      el(
        'main',
        {
          className: `flex-1 mx-auto w-full min-w-0 ${
            state.route === 'admin' ? 'max-w-[1380px]' : 'max-w-[1220px]'
          } px-2.5 sm:px-4 py-4 sm:py-6`,
        },
        mainContent
      ),
      renderBottomNav(),
      renderFloatingSocialButton(),
      renderSidebar()
    );
    root.appendChild(shell);
  }

  const modal = renderModal();
  if (modal) root.appendChild(modal);

  const toast = renderToast();
  if (toast) root.appendChild(toast);

  const spinner = renderSpinnerOverlay();
  if (spinner) root.appendChild(spinner);
}

export function mountJosefCard() {
  const root = document.getElementById('app');
  if (!root) return;

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.modal) setState({ modal: null });
      else if (state.adminSidebarOpen) setState({ adminSidebarOpen: false });
      else if (state.sidebarOpen) setState({ sidebarOpen: false });
    }
  });

  subscribe(() => renderApp(root));
  renderApp(root);
  bootstrapApp();
}
