import { clear, el, isSafeHref, isSafeImagePreviewUrl, renderSafeRichText, stripRichHtml } from '../dom.js';
import { formatMoney, formatUsdPrecise, t } from '../i18n.js';
import { svgIcon } from '../icons.js';
import { resolveFastMediaUrl } from '../media.js';
import { showOrderCooldownToast, showOrderDispatchedToast } from '../components/TransientOrderToast.js';
import { apiFetch, navigate, setState, showToast, state } from '../state.js';

let sliderInterval = null;
let currentSlideIndex = 0;
let level2SearchQuery = '';
let level3SearchQuery = '';
let level3AvailFilter = 'all'; // 'all' | 'available'
const orderCooldownMap = state.orderCooldownMap || new Map();

function normalizeTargetInputsKey(inputs) {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return '';
  const pairs = [];
  const keys = Object.keys(inputs).sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    const k = String(key || '').trim().toLowerCase();
    const v = String(inputs[key] ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
    if (k && v) {
      pairs.push(`${k}=${v}`);
    }
  }
  return pairs.join('&');
}

function stopSliderTimer() {
  if (sliderInterval) {
    clearInterval(sliderInterval);
    sliderInterval = null;
  }
}

function handleSlideClick(linkUrl) {
  if (!linkUrl) return;
  if (linkUrl.startsWith('#category:')) {
    const slug = linkUrl.replace('#category:', '').trim();
    const cat = state.categories.find((c) => c.slug === slug);
    if (cat) {
      navigate('category', { categoryId: cat.id, subcategoryId: null });
    }
  } else if (linkUrl === '#recharge') {
    if (state.user) navigate('recharge');
    else navigate('register');
  } else if (linkUrl === '#categories') {
    document.getElementById('categories-section')?.scrollIntoView({ behavior: 'smooth' });
  } else if (isSafeHref(linkUrl, false)) {
    const a = document.createElement('a');
    a.href = linkUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
  }
}

function renderFullBleedCover(
  imageUrl,
  altText,
  fallbackIcon = 'grid',
  imgHoverClass = 'group-hover:scale-105',
  options = {}
) {
  const priority = Boolean(options.priority);
  const fitMode = options.fit === 'contain' ? 'contain' : 'cover';
  const objectPos = typeof options.objectPosition === 'string' && options.objectPosition.trim()
    ? options.objectPosition.trim()
    : 'center';
  const container = el('div', {
    className:
      fitMode === 'contain'
        ? 'w-full h-full relative overflow-hidden bg-sky-50/70 dark:bg-[#0B0F17] es-sky-img-loading flex items-center justify-center'
        : 'w-full h-full relative overflow-hidden es-sky-fallback-art es-sky-img-loading',
  });

  const renderFallback = () => {
    container.classList.remove('es-sky-img-loading');
    clear(container);
    container.appendChild(
      el(
        'div',
        {
          className:
            'w-full h-full flex items-center justify-center bg-gradient-to-br from-[#0EA5E9] via-[#0284C7] to-[#0369A1] text-white/95',
        },
        svgIcon(fallbackIcon, fitMode === 'contain' ? 'w-8 h-8 sm:w-10 sm:h-10' : 'w-12 h-12')
      )
    );
  };

  const resolvedUrl = imageUrl ? resolveFastMediaUrl(imageUrl, state.settings) : '';
  if (resolvedUrl && isSafeImagePreviewUrl(resolvedUrl)) {
    const img = el('img', {
      src: resolvedUrl,
      alt: altText || state.settings?.store_name || 'JOZEF CARD',
      loading: priority ? 'eager' : 'lazy',
      decoding: 'async',
      fetchpriority: priority ? 'high' : 'auto',
      referrerPolicy: 'no-referrer',
      draggable: 'false',
      style: fitMode === 'cover' ? { objectPosition: objectPos } : undefined,
      className: `w-full h-full ${
        fitMode === 'contain' ? 'object-contain object-center' : 'object-cover'
      } ${imgHoverClass} transition-all duration-300 opacity-0`,
      onLoad: (e) => {
        container.classList.remove('es-sky-img-loading');
        e.currentTarget.classList.remove('opacity-0');
      },
      onError: () => renderFallback(),
    });
    if (img.complete && img.naturalWidth > 0) {
      container.classList.remove('es-sky-img-loading');
      img.classList.remove('opacity-0');
    }
    container.appendChild(img);
  } else {
    renderFallback();
  }

  return container;
}

function isProductAvailable(product) {
  if (!product) return false;
  if (product.is_in_stock !== undefined) return Boolean(product.is_in_stock);
  const flagAvail = Number(product.is_available ?? 1) === 1;
  const hasStock =
    product.product_type !== 'stock' ||
    product.stock_remaining === undefined ||
    Number(product.stock_remaining) > 0;
  return flagAvail && hasStock;
}

function resolveProductImage(product) {
  if (product.image_url && isSafeImagePreviewUrl(product.image_url)) return product.image_url;
  if (product.category_image_url && isSafeImagePreviewUrl(product.category_image_url)) {
    return product.category_image_url;
  }
  const visited = new Set();
  let curId = Number(product.category_id || 0);
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const cat = state.categories.find((c) => Number(c.id) === curId);
    if (!cat) break;
    if (cat.image_url && isSafeImagePreviewUrl(cat.image_url)) return cat.image_url;
    curId = Number(cat.parent_id || 0);
  }
  return '';
}

function openProductPurchaseModal(product) {
  if (!product) return;
  setState({
    selectedProduct: product,
    modal: { type: 'product-order', data: product },
  });
}

function getDescendantCategoryIds(categories, rootId) {
  const result = new Set();
  const rootNum = Number(rootId);
  if (!rootNum) return result;
  const queue = [rootNum];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (result.has(cur)) continue;
    result.add(cur);
    for (const c of categories || []) {
      if (Number(c.parent_id || 0) === cur && !result.has(Number(c.id))) {
        queue.push(Number(c.id));
      }
    }
  }
  return result;
}

function getCategoryAncestors(categories, targetId) {
  const chain = [];
  const visited = new Set();
  let curId = Number(targetId || 0);
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const node = (categories || []).find((c) => Number(c.id) === curId);
    if (!node) break;
    chain.unshift(node);
    curId = Number(node.parent_id || 0);
  }
  return chain;
}

function renderSlider() {
  const { sliders, lang } = state;
  stopSliderTimer();

  if (!sliders || sliders.length === 0) return null;
  if (currentSlideIndex >= sliders.length) currentSlideIndex = 0;

  const track = el('div', {
    className: 'flex w-full transition-transform duration-500 ease-out h-full',
    style: { transform: 'translateX(0%)' },
  });

  const isRtl = lang === 'ar';

  const dotsContainer = el('div', {
    className: 'absolute bottom-3 inset-x-0 flex items-center justify-center gap-1.5 z-10',
  });

  const updateSlidePosition = (nextIndex) => {
    currentSlideIndex = (nextIndex + sliders.length) % sliders.length;
    const offset = isRtl ? currentSlideIndex * 100 : -currentSlideIndex * 100;
    track.style.transform = `translateX(${offset}%)`;
    Array.from(dotsContainer.children).forEach((dot, idx) => {
      dot.className = `h-1.5 rounded-full transition-all cursor-pointer ${
        idx === currentSlideIndex ? 'w-6 bg-[#0284C7] dark:bg-[#38BDF8]' : 'w-1.5 bg-slate-400/50 dark:bg-white/45 hover:bg-slate-600/70'
      }`;
    });
  };

  sliders.forEach((slide, idx) => {
    const title = lang === 'ar' ? slide.title_ar : slide.title_en;
    const subtitle = lang === 'ar' ? slide.subtitle_ar : slide.subtitle_en;

    const slideCard = el(
      'div',
      {
        className: 'relative w-full shrink-0 es-slider-slide cursor-pointer select-none overflow-hidden bg-sky-50 dark:bg-[#0B0F17]',
        onClick: () => handleSlideClick(slide.link_url),
      },
      renderFullBleedCover(slide.image_url, title || 'Banner', 'sparkles', '', {
        priority: idx === 0,
        fit: 'cover',
        objectPosition: slide.image_position || 'center',
      }),
      title || subtitle
        ? el(
            'div',
            {
              className:
                'absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-900/25 to-transparent flex flex-col justify-end p-4 pb-8 sm:p-7 sm:pb-9',
            },
            el(
              'div',
              { className: 'relative z-10 max-w-2xl space-y-1.5 text-white' },
              title
                ? el('h2', {
                    className: 'text-lg sm:text-2xl font-bold tracking-tight leading-snug drop-shadow-sm',
                    text: title,
                  })
                : null,
              subtitle
                ? el('p', {
                    className: 'text-xs sm:text-sm text-sky-100/90 line-clamp-2',
                    text: subtitle,
                  })
                : null
            )
          )
        : null
    );

    track.appendChild(slideCard);
  });

  sliders.forEach((_, idx) => {
    dotsContainer.appendChild(
      el('button', {
        type: 'button',
        'aria-label': `Slide ${idx + 1}`,
        onClick: (e) => {
          e.stopPropagation();
          updateSlidePosition(idx);
        },
      })
    );
  });

  let dragStartX = null;
  let dragging = false;

  const wrapper = el(
    'section',
    {
      className:
        'relative w-full es-slider-shell rounded-2xl overflow-hidden border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] es-sky-glow-ring',
      onPointerdown: (e) => {
        dragStartX = e.clientX;
        dragging = true;
        stopSliderTimer();
      },
      onPointerup: (e) => {
        if (!dragging || dragStartX === null) return;
        const delta = e.clientX - dragStartX;
        dragging = false;
        dragStartX = null;
        if (Math.abs(delta) > 40) {
          if (isRtl) {
            updateSlidePosition(delta > 0 ? currentSlideIndex + 1 : currentSlideIndex - 1);
          } else {
            updateSlidePosition(delta < 0 ? currentSlideIndex + 1 : currentSlideIndex - 1);
          }
        }
        startTimer();
      },
      onMouseenter: stopSliderTimer,
      onMouseleave: () => startTimer(),
    },
    track,
    dotsContainer,
    sliders.length > 1
      ? el(
          'button',
          {
            type: 'button',
            'aria-label': 'Previous slide',
            className:
              'hidden sm:flex absolute top-1/2 -translate-y-1/2 start-3 z-10 w-9 h-9 rounded-full bg-[#061121]/70 hover:bg-[#0284C7]/90 text-white items-center justify-center backdrop-blur-sm transition-colors cursor-pointer border border-sky-400/30',
            onClick: (e) => {
              e.stopPropagation();
              updateSlidePosition(currentSlideIndex - 1);
            },
          },
          svgIcon(isRtl ? 'chevron-right' : 'chevron-left', 'w-5 h-5')
        )
      : null,
    sliders.length > 1
      ? el(
          'button',
          {
            type: 'button',
            'aria-label': 'Next slide',
            className:
              'hidden sm:flex absolute top-1/2 -translate-y-1/2 end-3 z-10 w-9 h-9 rounded-full bg-[#061121]/70 hover:bg-[#0284C7]/90 text-white items-center justify-center backdrop-blur-sm transition-colors cursor-pointer border border-sky-400/30',
            onClick: (e) => {
              e.stopPropagation();
              updateSlidePosition(currentSlideIndex + 1);
            },
          },
          svgIcon(isRtl ? 'chevron-left' : 'chevron-right', 'w-5 h-5')
        )
      : null
  );

  function startTimer() {
    stopSliderTimer();
    if (sliders.length > 1) {
      sliderInterval = setInterval(() => {
        if (state.route !== 'store') {
          stopSliderTimer();
          return;
        }
        updateSlidePosition(currentSlideIndex + 1);
      }, 4500);
    }
  }

  updateSlidePosition(currentSlideIndex);
  startTimer();

  return wrapper;
}

const MOBILE_GRID_COLS = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
};

const DESKTOP_GRID_COLS = {
  2: 'md:grid-cols-2 lg:grid-cols-2',
  3: 'md:grid-cols-3 lg:grid-cols-3',
  4: 'md:grid-cols-3 lg:grid-cols-4',
  5: 'md:grid-cols-3 lg:grid-cols-5',
  6: 'md:grid-cols-4 lg:grid-cols-6',
};

function getLayoutGridClasses(groupKey, defaults) {
  const layout = state.settings?.card_layout_json?.[groupKey] || defaults;
  const homeColsVal = Number(state.settings?.home_columns);
  const deskNum =
    groupKey === 'categories' && [3, 4, 5].includes(homeColsVal)
      ? homeColsVal
      : Number(layout.cols_desktop || defaults.cols_desktop);
  const desk = DESKTOP_GRID_COLS[deskNum] || DESKTOP_GRID_COLS[defaults.cols_desktop];

  if (groupKey === 'categories') {
    const isLegacyUntouched =
      Number(layout.cols_mobile) === 2 && String(layout.shape || '') === '1:1';
    const mobCount = isLegacyUntouched
      ? 3
      : Number(layout.cols_mobile || defaults.cols_mobile || 3);
    const mob =
      mobCount === 1
        ? 'grid-cols-1'
        : mobCount === 2
          ? 'grid-cols-2'
          : 'grid-cols-3';
    const smClass = mobCount === 1 ? 'sm:grid-cols-2' : 'sm:grid-cols-3';
    const shape =
      layout.shape === '16:9'
        ? 'aspect-[16/10]'
        : layout.shape === '4:3'
          ? 'aspect-[5/4]'
          : 'aspect-[4/3]';
    return {
      gridClass: `grid ${mob} ${smClass} ${desk} gap-2 sm:gap-2.5 lg:gap-3 items-stretch`,
      shapeClass: shape,
    };
  }

  const isLegacyProductsUntouched =
    Number(layout.cols_mobile) === 1 && String(layout.shape || '') === '16:9';
  const prodMobCount = isLegacyProductsUntouched
    ? 3
    : Number(layout.cols_mobile || defaults.cols_mobile || 3);
  const mob = MOBILE_GRID_COLS[prodMobCount] || MOBILE_GRID_COLS[3];
  const prodSmClass = prodMobCount === 1 ? 'sm:grid-cols-2' : 'sm:grid-cols-3';
  const shape = layout.shape === '16:9' && !isLegacyProductsUntouched ? 'aspect-[16/9]' : 'aspect-square';
  return { gridClass: `grid ${mob} ${prodSmClass} ${desk} gap-2 sm:gap-3.5`, shapeClass: shape };
}

function getPackageSquareGridClass() {
  const layout = state.settings?.card_layout_json?.products || {};
  const deskNum = Number(layout.cols_desktop || 4);
  const deskMap = {
    2: 'md:grid-cols-3 lg:grid-cols-3',
    3: 'md:grid-cols-3 lg:grid-cols-4',
    4: 'md:grid-cols-4 lg:grid-cols-4',
    5: 'md:grid-cols-4 lg:grid-cols-5',
    6: 'md:grid-cols-4 lg:grid-cols-6',
  };
  const desk = deskMap[deskNum] || 'md:grid-cols-4 lg:grid-cols-4';
  return `grid grid-cols-3 sm:grid-cols-3 ${desk} gap-2 sm:gap-3.5`;
}

function getTitleColorClass(hex, lightDefaultHex, baseCls) {
  const clean = String(hex || '').trim().toUpperCase();
  if (clean && clean !== lightDefaultHex && clean !== '#FFFFFF' && clean !== '#0F172A' && clean !== '#4C0519') {
    return `${baseCls}`;
  }
  return 'text-slate-900 dark:text-white';
}

function renderNewsTicker() {
  const { newsTicker, lang } = state;
  if (!newsTicker || newsTicker.length === 0) return null;
  const isAr = lang === 'ar';

  const makeItems = () =>
    newsTicker.map((item) => {
      const label = isAr ? item.text_ar : item.text_en || item.text_ar;
      return el(
        'button',
        {
          type: 'button',
          dir: isAr ? 'rtl' : 'ltr',
          className:
            'inline-flex items-center gap-2 text-xs font-semibold text-white hover:text-sky-100 cursor-pointer shrink-0',
          onClick: () => handleSlideClick(item.link_url),
        },
        el('span', { className: 'w-2 h-2 rounded-full bg-white/90 shrink-0' }),
        el('span', { text: label })
      );
    });

  return el(
    'div',
    {
      className:
        'rounded-2xl bg-gradient-to-r from-[#0284C7] via-[#0EA5E9] to-[#38BDF8] dark:from-[#0369A1] dark:via-[#0284C7] dark:to-[#0EA5E9] border border-sky-300/50 dark:border-sky-500/30 px-4 py-2.5 flex items-center gap-3 overflow-hidden shadow-[0_10px_28px_-12px_rgba(2,132,199,0.45)]',
    },
    el(
      'span',
      {
        className:
          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/20 dark:bg-[#05070B]/45 border border-white/30 text-white text-[11px] font-bold shrink-0 whitespace-nowrap shadow-xs',
      },
      svgIcon('bell', 'w-3.5 h-3.5'),
      el('span', { text: isAr ? 'آخر الأخبار' : 'News' })
    ),
    el(
      'div',
      { dir: 'ltr', className: 'flex-1 overflow-hidden' },
      el('div', { className: 'es-ticker-track' }, ...makeItems(), ...makeItems())
    )
  );
}

function renderProductCard(product) {
  const { lang, currency, settings, user } = state;
  const rates = settings.exchange_rates || { USD: 1 };
  const colors = settings.theme_colors_json || {};
  const { shapeClass } = getLayoutGridClasses('products', { cols_desktop: 4, cols_mobile: 3, shape: '1:1' });
  const name = lang === 'ar' ? product.name_ar : product.name_en;
  const desc = stripRichHtml(lang === 'ar' ? product.description_ar : product.description_en);
  const catName = lang === 'ar' ? product.category_name_ar : product.category_name_en;
  const delivery = lang === 'ar' ? product.delivery_time_ar : product.delivery_time_en;
  const coverUrl = resolveProductImage(product);
  const available = isProductAvailable(product);

  const basePrice = Number(product.base_price_usd ?? product.price_usd ?? 0);
  const effectivePrice = Number(product.effective_price_usd ?? product.price_usd ?? 0);
  const hasDiscount = effectivePrice < basePrice;

  const prodTitleColorCls = getTitleColorClass(
    colors.product_title,
    '#0F172A',
    'text-[var(--es-prod-title,#0F172A)]'
  );
  const prodPriceColorCls =
    colors.product_price && !['#9F1239', '#A78BFA', '#7DD3FC', '#0284C7'].includes(colors.product_price.toUpperCase())
      ? 'text-[var(--es-prod-price,#0284C7)]'
      : 'text-[#0284C7] dark:text-[#38BDF8]';

  const statusText = available
    ? !user
      ? `${t(lang, 'availableForPurchase')} · ${t(lang, 'requiresLoginNote')}`
      : t(lang, 'availableForPurchase')
    : t(lang, 'unavailableNow');

  return el(
    'article',
    {
      'aria-disabled': available ? undefined : 'true',
      className: `group min-w-0 w-full rounded-xl sm:rounded-2xl overflow-hidden es-sky-card flex flex-col justify-between transition-all ${
        available
          ? 'cursor-pointer hover:-translate-y-0.5'
          : 'cursor-not-allowed select-none opacity-60 grayscale-[45%] blur-[1.2px]'
      }`,
      onClick: available ? () => openProductPurchaseModal(product) : undefined,
    },
    el(
      'div',
      { className: available ? undefined : 'pointer-events-none' },
      el(
        'div',
        { className: `w-full ${shapeClass} overflow-hidden relative` },
        renderFullBleedCover(coverUrl, name, 'package', available ? 'group-hover:scale-105' : '')
      ),
      el(
        'div',
        { className: 'p-2 sm:p-4 pb-1 sm:pb-2 space-y-1 sm:space-y-2' },
        el(
          'div',
          { className: 'flex items-center justify-between gap-1 text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400' },
          el('span', { className: 'truncate', text: catName || '' }),
          el('span', { className: 'hidden sm:inline shrink-0', text: delivery })
        ),
        el('h3', {
          className: `text-[11px] sm:text-base font-bold ${prodTitleColorCls} leading-snug line-clamp-2`,
          text: name,
        }),
        desc
          ? el('p', {
              className: 'hidden sm:line-clamp-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed',
              text: desc,
            })
          : null,
        el(
          'div',
          { className: 'flex items-center gap-1 sm:gap-1.5 pt-0.5 text-[10px] sm:text-[11px] font-semibold' },
          el('span', {
            className: `w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full shrink-0 ${
              available ? 'bg-emerald-500' : 'bg-rose-500'
            }`,
          }),
          el('span', {
            className: `truncate ${
              available
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`,
            text: statusText,
          })
        )
      )
    ),
    el(
      'div',
      {
        className: `mx-2 sm:mx-4 mb-2 sm:mb-4 mt-1.5 sm:mt-2 pt-2 sm:pt-3 border-t border-sky-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 ${
          available ? '' : 'pointer-events-none'
        }`,
      },
      el(
        'div',
        { className: 'flex flex-col min-w-0' },
        el('span', {
          className: `text-[11px] sm:text-base font-bold font-mono-num truncate ${prodPriceColorCls}`,
          text: formatMoney(effectivePrice, currency, rates),
        }),
        hasDiscount
          ? el('span', {
              className: 'text-[9px] sm:text-[11px] font-mono-num text-slate-400 dark:text-slate-500 line-through',
              text: formatMoney(basePrice, currency, rates),
            })
          : null
      ),
      el('span', {
        className: available
          ? 'text-center px-2 sm:px-3.5 py-1 sm:py-1.5 rounded-lg sm:rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white text-[10px] sm:text-xs font-bold transition-opacity group-hover:opacity-95 whitespace-nowrap shadow-xs'
          : 'text-center px-2 sm:px-3.5 py-1 sm:py-1.5 rounded-lg sm:rounded-xl bg-slate-100 dark:bg-[#0B0F17] text-slate-400 dark:text-slate-500 text-[10px] sm:text-xs font-semibold whitespace-nowrap',
        text: available ? (lang === 'ar' ? 'طلب الآن' : 'Order') : t(lang, 'unavailableNow'),
      })
    )
  );
}

function renderSquarePackageTile(product, categoryFallbackImage = '', options = {}) {
  const { lang, currency, settings } = state;
  const rates = settings.exchange_rates || { USD: 1 };
  const colors = settings.theme_colors_json || {};
  const isAr = lang === 'ar';
  const name = isAr ? product.name_ar : product.name_en;
  const coverUrl = resolveProductImage(product) || categoryFallbackImage;
  const available = isProductAvailable(product);
  const selected = Boolean(options.selected);

  const basePrice = Number(product.base_price_usd ?? product.price_usd ?? 0);
  const effectivePrice = Number(product.effective_price_usd ?? product.price_usd ?? 0);
  const hasDiscount = effectivePrice < basePrice;

  const prodTitleColorCls = getTitleColorClass(
    colors.product_title,
    '#0F172A',
    'text-[var(--es-prod-title,#0F172A)]'
  );
  const prodPriceColorCls =
    colors.product_price && !['#9F1239', '#A78BFA', '#7DD3FC', '#0284C7'].includes(colors.product_price.toUpperCase())
      ? 'text-[var(--es-prod-price,#0284C7)]'
      : 'text-[#0284C7] dark:text-[#38BDF8]';

  return el(
    'article',
    {
      role: available ? 'button' : undefined,
      tabIndex: available ? 0 : undefined,
      'aria-disabled': available ? undefined : 'true',
      className: `group min-w-0 w-full rounded-xl sm:rounded-2xl overflow-hidden es-sky-card flex flex-col justify-between transition-all ${
        selected ? 'ring-2 ring-[#0EA5E9] border-[#0EA5E9]' : ''
      } ${
        available
          ? 'cursor-pointer hover:-translate-y-0.5'
          : 'cursor-not-allowed select-none opacity-65 grayscale-[40%]'
      }`,
      onClick: available ? () => openProductPurchaseModal(product) : undefined,
      onKeydown: available
        ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openProductPurchaseModal(product);
            }
          }
        : undefined,
    },
    el(
      'div',
      { className: `w-full aspect-square overflow-hidden relative ${available ? '' : 'pointer-events-none'}` },
      renderFullBleedCover(coverUrl, name, 'package', available ? 'group-hover:scale-105' : ''),
      !available
        ? el('span', {
            className:
              'absolute top-1.5 end-1.5 z-10 px-1.5 py-0.5 rounded-md bg-rose-600/90 text-white text-[9px] font-bold shadow-xs',
            text: isAr ? 'غير متوفر' : 'N/A',
          })
        : hasDiscount
          ? el('span', {
              className:
                'absolute top-1.5 start-1.5 z-10 px-1.5 py-0.5 rounded-md bg-amber-500/95 text-white text-[9px] font-bold shadow-xs font-mono-num',
              text: basePrice > 0 ? `-${Math.max(1, Math.round(((basePrice - effectivePrice) / basePrice) * 100))}%` : 'VIP',
            })
          : null
    ),
    el(
      'div',
      {
        className: `p-1.5 sm:p-3 flex-1 flex flex-col justify-between gap-1 sm:gap-1.5 text-center ${
          available ? '' : 'pointer-events-none'
        }`,
      },
      el('h3', {
        className: `text-[11px] sm:text-xs font-bold ${prodTitleColorCls} leading-tight line-clamp-2 min-h-[1.75rem] sm:min-h-[1.85rem] flex items-center justify-center`,
        text: name,
      }),
      el(
        'div',
        { className: 'flex flex-col items-center gap-0.5' },
        el('span', {
          className: `text-[11px] sm:text-sm font-extrabold font-mono-num ${prodPriceColorCls} leading-tight truncate max-w-full`,
          text: formatMoney(effectivePrice, currency, rates),
        }),
        hasDiscount
          ? el('span', {
              className: 'text-[9px] sm:text-[11px] font-mono-num text-slate-400 dark:text-slate-500 line-through leading-none',
              text: formatMoney(basePrice, currency, rates),
            })
          : null
      ),
      el('span', {
        className: available
          ? selected
            ? 'w-full py-1 sm:py-1.5 px-1.5 sm:px-2.5 rounded-lg bg-[#0284C7] text-white text-[10px] sm:text-xs font-bold transition-colors whitespace-nowrap shadow-xs'
            : 'w-full py-1 sm:py-1.5 px-1.5 sm:px-2.5 rounded-lg bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] group-hover:opacity-95 text-white text-[10px] sm:text-xs font-bold transition-opacity whitespace-nowrap shadow-xs'
          : 'w-full py-1 sm:py-1.5 px-1.5 sm:px-2.5 rounded-lg bg-slate-100 dark:bg-[#0B0F17] text-slate-400 dark:text-slate-500 text-[10px] sm:text-xs font-semibold whitespace-nowrap',
        text: available
          ? selected
            ? isAr
              ? 'مختار حالياً'
              : 'Selected'
            : isAr
              ? 'شراء'
              : 'Buy'
          : isAr
            ? 'غير متوفر'
            : 'Unavailable',
      })
    )
  );
}


function renderFullBleedCategoryTile(cat, shapeClass, _subtitleText, onClick, options = {}) {
  const { lang, settings } = state;
  const colors = settings?.theme_colors_json || {};
  const catTitleColorCls = getTitleColorClass(
    colors.category_title,
    '#0F172A',
    'text-[var(--es-cat-title,#0F172A)]'
  );
  const title = lang === 'ar' ? cat.name_ar : cat.name_en;
  const imageAspectClass =
    shapeClass === 'aspect-[5/4]'
      ? 'aspect-[5/4]'
      : shapeClass === 'aspect-[16/10]'
        ? 'aspect-[16/10]'
        : 'aspect-[4/3]';

  return el(
    'button',
    {
      type: 'button',
      'aria-label': title,
      className:
        'group min-w-0 w-full flex flex-col items-center text-center cursor-pointer bg-transparent p-0 focus:outline-none',
      onClick,
    },
    el(
      'div',
      {
        className: `w-full ${imageAspectClass} rounded-xl sm:rounded-2xl overflow-hidden bg-sky-50/70 dark:bg-[#0B0F17] shadow-[0_8px_20px_-10px_rgba(2,132,199,0.28)] dark:shadow-[0_10px_24px_-10px_rgba(0,0,0,0.75)] group-hover:-translate-y-0.5 group-hover:shadow-[0_14px_28px_-10px_rgba(14,165,233,0.38)] transition-all duration-200`,
      },
      renderFullBleedCover(cat.image_url, title, cat.icon_key || 'grid', 'group-hover:scale-[1.04]', {
        ...options,
        fit: 'cover',
      })
    ),
    el('h3', {
      className: `w-full pt-1.5 sm:pt-2 px-0.5 sm:px-1 text-[11px] sm:text-[13.5px] font-bold ${catTitleColorCls} leading-[1.28] text-center line-clamp-2 break-words`,
      text: title,
    })
  );
}

export function renderStorefrontHome() {
  const { lang, categories, products, searchQuery, settings } = state;
  const topCategories = categories.filter((c) => !c.parent_id);
  const catLayout = getLayoutGridClasses('categories', { cols_desktop: 4, cols_mobile: 3, shape: '16:10' });
  const packageGridClass = getPackageSquareGridClass();

  const welcomeCfg = settings?.welcome_config_json || {};
  if (state.initialized && !state.welcomeShownThisSession && welcomeCfg.enabled && welcomeCfg.content_html) {
    state.welcomeShownThisSession = true;
    setTimeout(() => {
      if (!state.modal && state.route === 'store') {
        setState({ modal: { type: 'welcome-popup' } });
        const closeSec = Number(welcomeCfg.auto_close_sec || 0);
        if (closeSec > 0) {
          setTimeout(() => {
            if (state.modal?.type === 'welcome-popup') {
              setState({ modal: null });
            }
          }, closeSec * 1000);
        }
      }
    }, 60);
  }

  const searchInput = el('input', {
    type: 'search',
    value: searchQuery,
    placeholder: t(lang, 'searchPlaceholder'),
    className:
      'flex-1 min-w-0 bg-transparent ps-4 pe-2 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none',
    onInput: (e) => {
      state.searchQuery = e.target.value;
      const resultsEl = document.getElementById('search-results-container');
      if (resultsEl) {
        renderSearchResultsInto(resultsEl);
      }
    },
  });

  function renderSearchResultsInto(container) {
    const q = state.searchQuery.trim().toLowerCase();
    clear(container);
    container.classList.toggle('hidden', !q);
    if (!q) return;

    const matchedSubs = categories.filter(
      (c) =>
        c.parent_id &&
        (`${c.name_ar} ${c.name_en} ${c.description_ar} ${c.description_en}`).toLowerCase().includes(q)
    );

    const matchedProds = products.filter(
      (p) =>
        p.name_ar.toLowerCase().includes(q) ||
        p.name_en.toLowerCase().includes(q) ||
        (p.description_ar || '').toLowerCase().includes(q) ||
        (p.description_en || '').toLowerCase().includes(q) ||
        (p.category_name_ar || '').toLowerCase().includes(q) ||
        (p.category_name_en || '').toLowerCase().includes(q)
    );

    container.appendChild(
      el(
        'div',
        { className: 'space-y-5' },
        matchedSubs.length > 0
          ? el(
              'div',
              { className: 'space-y-3' },
              el('h3', {
                className: 'text-sm font-bold text-[#0284C7] dark:text-[#38BDF8]',
                text: `${t(lang, 'servicesHeading')} (${matchedSubs.length})`,
              }),
              el(
                'div',
                { className: catLayout.gridClass },
                ...matchedSubs.map((sub) => {
                  const descIds = getDescendantCategoryIds(categories, sub.id);
                  const subCount = products.filter((p) => descIds.has(Number(p.category_id))).length;
                  const ancestors = getCategoryAncestors(categories, sub.id);
                  const rootCat = ancestors[0] || sub;
                  return renderFullBleedCategoryTile(
                    sub,
                    catLayout.shapeClass,
                    `${subCount} ${t(lang, 'packagesCount')}`,
                    () => navigate('category', { categoryId: rootCat.id, subcategoryId: sub.id === rootCat.id ? null : sub.id })
                  );
                })
              )
            )
          : null,
        el(
          'div',
          { className: 'space-y-3' },
          el('h2', {
            className: 'text-lg font-bold text-slate-900 dark:text-white',
            text: `${t(lang, 'searchResults')} (${matchedProds.length})`,
          }),
          matchedProds.length > 0
            ? el('div', { className: packageGridClass }, ...matchedProds.map((p) => renderSquarePackageTile(p)))
            : matchedSubs.length === 0
              ? el('p', {
                  className: 'text-sm text-slate-600 dark:text-slate-300 py-4',
                  text: t(lang, 'noProductsFound'),
                })
              : null
        )
      )
    );
  }

  const searchResultsContainer = el('div', {
    id: 'search-results-container',
    className: searchQuery.trim() ? '' : 'hidden',
  });
  if (searchQuery.trim()) {
    renderSearchResultsInto(searchResultsContainer);
  }

  return el(
    'div',
    { className: 'space-y-4 sm:space-y-5' },
    // 1. Auto-rotating DB Slider
    renderSlider(),

    // 2. Blue News Ticker Marquee (directly above Search Bar)
    renderNewsTicker(),

    // 3. Soft Rounded Pill Search Bar with Circular Search Action Button
    el(
      'form',
      {
        className:
          'rounded-full bg-white dark:bg-[#111827] border border-sky-200/85 dark:border-slate-700/85 shadow-[0_8px_24px_-10px_rgba(2,132,199,0.22)] dark:shadow-[0_10px_26px_-10px_rgba(0,0,0,0.65)] p-1.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-[#0EA5E9]/45 transition-shadow',
        onSubmit: (e) => {
          e.preventDefault();
          const resultsEl = document.getElementById('search-results-container');
          if (resultsEl) {
            renderSearchResultsInto(resultsEl);
          }
          if (!state.searchQuery.trim()) {
            searchInput.focus();
          }
        },
      },
      searchInput,
      el(
        'button',
        {
          type: 'submit',
          'aria-label': t(lang, 'searchPlaceholder'),
          className:
            'w-10 h-10 rounded-full bg-gradient-to-br from-[#0EA5E9] to-[#0284C7] hover:opacity-95 text-white flex items-center justify-center shrink-0 shadow-md shadow-sky-500/25 cursor-pointer transition-transform active:scale-95',
        },
        svgIcon('search', 'w-4 h-4')
      )
    ),

    searchResultsContainer,

    // 3. Main Categories Grid directly below Search Bar
    el(
      'section',
      { id: 'categories-section', className: 'space-y-3 sm:space-y-4 pt-0.5' },
      el('h2', {
        className: 'text-base sm:text-lg font-bold text-slate-900 dark:text-white',
        text: t(lang, 'allCategories'),
      }),
      el(
        'div',
        { className: catLayout.gridClass },
        ...topCategories.map((cat, idx) =>
          renderFullBleedCategoryTile(
            cat,
            catLayout.shapeClass,
            '',
            () => {
              level2SearchQuery = '';
              level3SearchQuery = '';
              level3AvailFilter = 'all';
              navigate('category', { categoryId: cat.id, subcategoryId: null });
            },
            { priority: idx < 5 }
          )
        )
      )
    )
  );
}

export function renderCategoryView() {
  const { lang, categories, products, selectedCategoryId, selectedSubcategoryId } = state;
  const activeNodeId = Number(selectedSubcategoryId || selectedCategoryId || 0);
  const activeNode =
    categories.find((c) => Number(c.id) === activeNodeId) ||
    categories.find((c) => Number(c.id) === Number(selectedCategoryId));
  if (!activeNode) return renderStorefrontHome();

  const ancestors = getCategoryAncestors(categories, activeNode.id);
  const rootCategory = ancestors[0] || activeNode;
  const parentNode = ancestors.length > 1 ? ancestors[ancestors.length - 2] : null;
  const inheritedFallbackImg = [...ancestors].reverse().find((a) => a.image_url)?.image_url || '';

  const subcategories = categories.filter((c) => Number(c.parent_id || 0) === Number(activeNode.id));
  const activeDescIds = getDescendantCategoryIds(categories, activeNode.id);
  const subDescIds = new Set([...activeDescIds].filter((id) => id !== Number(activeNode.id)));
  const siblingCategories = parentNode
    ? categories.filter((c) => Number(c.parent_id || 0) === Number(parentNode.id))
    : [];

  const buildAncestorsBreadcrumb = () =>
    el(
      'nav',
      { className: 'flex flex-wrap items-center gap-2 text-xs font-semibold' },
        el(
          'button',
          {
            type: 'button',
            className: 'inline-flex items-center gap-1 text-[#0284C7] dark:text-[#38BDF8] hover:underline cursor-pointer',
            onClick: () => navigate('store', { categoryId: null, subcategoryId: null }),
          },
          svgIcon(lang === 'ar' ? 'chevron-right' : 'chevron-left', 'w-4 h-4'),
          el('span', { text: t(lang, 'allCategories') })
        ),
        ...ancestors.flatMap((anc) => {
          const isCurrent = Number(anc.id) === Number(activeNode.id);
          return [
            el('span', { className: 'text-slate-400 dark:text-slate-500', text: '/' }),
            isCurrent
              ? el('span', {
                  className: 'text-slate-900 dark:text-white font-bold',
                  text: lang === 'ar' ? anc.name_ar : anc.name_en,
                })
              : el('button', {
                  type: 'button',
                  className: 'text-[#0284C7] dark:text-[#38BDF8] hover:underline cursor-pointer',
                  text: lang === 'ar' ? anc.name_ar : anc.name_en,
                  onClick: () => {
                    level2SearchQuery = '';
                    level3SearchQuery = '';
                    navigate('category', {
                      categoryId: rootCategory.id,
                      subcategoryId: Number(anc.id) === Number(rootCategory.id) ? null : anc.id,
                    });
                  },
                }),
          ];
        })
    );

  // Hub Level: Whenever activeNode has child categories (supports Main -> Sub -> Sub-sub -> ...)
  if (subcategories.length > 0) {
    const directProducts = products.filter((p) => Number(p.category_id) === Number(activeNode.id));
    const totalCatProducts = products.filter((p) => activeDescIds.has(Number(p.category_id))).length;

    const servicesGridContainer = el('div', { className: 'space-y-6' });

    const renderLevel2Filtered = () => {
      clear(servicesGridContainer);
      const q = level2SearchQuery.trim().toLowerCase();
      const matchedSubs = subcategories.filter((sub) => {
        if (!q) return true;
        return `${sub.name_ar} ${sub.name_en} ${sub.description_ar || ''} ${sub.description_en || ''}`
          .toLowerCase()
          .includes(q);
      });

      const matchedDirectProducts = directProducts.filter((p) => {
        if (!q) return true;
        return `${p.name_ar} ${p.name_en} ${p.description_ar || ''} ${p.description_en || ''}`
          .toLowerCase()
          .includes(q);
      });

      const matchedSubPackages = q
        ? products.filter(
            (p) =>
              subDescIds.has(Number(p.category_id)) &&
              `${p.name_ar} ${p.name_en} ${p.description_ar || ''}`.toLowerCase().includes(q)
          )
        : [];

      const subCatLayout = getLayoutGridClasses('categories', {
        cols_desktop: 4,
        cols_mobile: 3,
        shape: '16:10',
      });

      const subTiles = matchedSubs.map((sub) => {
        const subChildCount = categories.filter((c) => Number(c.parent_id || 0) === Number(sub.id)).length;
        const subTreeIds = getDescendantCategoryIds(categories, sub.id);
        const subProdCount = products.filter((p) => subTreeIds.has(Number(p.category_id))).length;
        const tileCat = {
          ...sub,
          image_url: sub.image_url || inheritedFallbackImg,
        };
        const tileSubtitle =
          subChildCount > 0
            ? `${subChildCount} ${t(lang, 'servicesCount')} · ${subProdCount} ${t(lang, 'packagesCount')}`
            : `${subProdCount} ${t(lang, 'packagesCount')}`;
        return renderFullBleedCategoryTile(
          tileCat,
          subCatLayout.shapeClass,
          tileSubtitle,
          () => {
            level2SearchQuery = '';
            level3SearchQuery = '';
            level3AvailFilter = 'all';
            navigate('category', { categoryId: rootCategory.id, subcategoryId: sub.id });
          }
        );
      });

      if (subTiles.length > 0) {
        servicesGridContainer.appendChild(
          el(
            'div',
            { className: 'space-y-3.5' },
            el(
              'div',
              { className: 'flex items-center justify-between' },
              el('h2', {
                className: 'text-base sm:text-lg font-bold text-slate-900 dark:text-white',
                text: t(lang, 'servicesHeading'),
              }),
              el('span', {
                className: 'text-xs font-mono-num text-[#0284C7] dark:text-[#38BDF8] font-semibold',
                text: `${subTiles.length} ${t(lang, 'servicesCount')}`,
              })
            ),
            el(
              'div',
              {
                className: subCatLayout.gridClass,
              },
              ...subTiles
            )
          )
        );
      }

      if (matchedDirectProducts.length > 0) {
        servicesGridContainer.appendChild(
          el(
            'div',
            { className: 'space-y-3.5' },
            el(
              'div',
              { className: 'flex items-center justify-between' },
              el('h3', {
                className: 'text-base sm:text-lg font-bold text-slate-900 dark:text-white',
                text: t(lang, 'packagesHeading'),
              }),
              el('span', {
                className: 'text-xs font-mono-num text-[#0284C7] dark:text-[#38BDF8] font-semibold',
                text: `${matchedDirectProducts.length} ${t(lang, 'packagesCount')}`,
              })
            ),
            el(
              'div',
              { className: getPackageSquareGridClass() },
              ...matchedDirectProducts.map((p) =>
                renderSquarePackageTile(p, activeNode.image_url || inheritedFallbackImg)
              )
            )
          )
        );
      }

      if (subTiles.length === 0 && matchedDirectProducts.length === 0 && matchedSubPackages.length === 0) {
        servicesGridContainer.appendChild(
          el('p', {
            className: 'text-sm text-slate-500 dark:text-slate-400 py-8 text-center',
            text: t(lang, 'noProductsFound'),
          })
        );
      }

      if (q && matchedSubPackages.length > 0) {
        servicesGridContainer.appendChild(
          el(
            'div',
            { className: 'space-y-3.5' },
            el('h3', {
              className: 'text-base font-bold text-slate-900 dark:text-white',
              text: `${t(lang, 'searchResults')} (${matchedSubPackages.length})`,
            }),
            el(
              'div',
              { className: getPackageSquareGridClass() },
              ...matchedSubPackages.map((p) => renderSquarePackageTile(p, inheritedFallbackImg))
            )
          )
        );
      }
    };

    renderLevel2Filtered();

    const quickServiceSearch = el('input', {
      type: 'search',
      value: level2SearchQuery,
      placeholder: t(lang, 'quickServiceSearch'),
      className:
        'w-full rounded-xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] ps-10 pe-4 py-3 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9] shadow-sm',
      onInput: (e) => {
        level2SearchQuery = e.target.value;
        renderLevel2Filtered();
      },
    });

    return el(
      'div',
      { className: 'space-y-6' },
      buildAncestorsBreadcrumb(),

      // Category Banner Header
      el(
        'div',
        { className: 'rounded-2xl es-sky-banner p-4 sm:p-5 flex items-center justify-between gap-4 flex-wrap' },
        el(
          'div',
          { className: 'flex items-center gap-4 min-w-0 flex-1' },
          el(
            'div',
            { className: 'w-20 sm:w-24 aspect-[16/10] rounded-xl overflow-hidden shrink-0 shadow-sm bg-white/90 dark:bg-[#0B0F17]' },
            renderFullBleedCover(
              activeNode.image_url || inheritedFallbackImg,
              lang === 'ar' ? activeNode.name_ar : activeNode.name_en,
              activeNode.icon_key || 'grid',
              '',
              { fit: 'contain' }
            )
          ),
          el(
            'div',
            { className: 'min-w-0 flex-1' },
            el('h1', {
              className: 'text-lg sm:text-xl font-bold text-white',
              text: lang === 'ar' ? activeNode.name_ar : activeNode.name_en,
            }),
            el('p', {
              className: 'text-xs sm:text-sm text-sky-100 mt-1 line-clamp-2',
              text: lang === 'ar' ? activeNode.description_ar : activeNode.description_en,
            }),
            el('p', {
              className: 'text-[11px] font-semibold font-mono-num text-sky-100 mt-1.5',
              text: `${subcategories.length} ${t(lang, 'servicesCount')} · ${totalCatProducts} ${t(lang, 'packagesCount')}`,
            })
          )
        ),
        parentNode
          ? el(
              'button',
              {
                type: 'button',
                className:
                  'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/20 hover:bg-white/30 dark:bg-[#0B0F17]/75 dark:hover:bg-[#111827] border border-white/30 dark:border-slate-700 text-xs font-bold text-white transition-colors cursor-pointer shrink-0',
                onClick: () =>
                  navigate('category', {
                    categoryId: rootCategory.id,
                    subcategoryId: Number(parentNode.id) === Number(rootCategory.id) ? null : parentNode.id,
                  }),
              },
              svgIcon(lang === 'ar' ? 'chevron-right' : 'chevron-left', 'w-4 h-4'),
              el('span', { text: lang === 'ar' ? parentNode.name_ar : parentNode.name_en })
            )
          : null
      ),

      siblingCategories.length > 1
        ? el(
            'div',
            { className: 'flex items-center gap-2 overflow-x-auto pb-1' },
            ...siblingCategories.map((sub) =>
              el('button', {
                type: 'button',
                className: `px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  Number(activeNode.id) === Number(sub.id)
                    ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-xs'
                    : 'es-sky-card text-slate-700 dark:text-slate-200 hover:text-[#0284C7] dark:hover:text-white'
                }`,
                text: lang === 'ar' ? sub.name_ar : sub.name_en,
                onClick: () => {
                  level2SearchQuery = '';
                  level3SearchQuery = '';
                  navigate('category', {
                    categoryId: rootCategory.id,
                    subcategoryId: Number(sub.id) === Number(rootCategory.id) ? null : sub.id,
                  });
                },
              })
            )
          )
        : null,

      // Quick Service Search Bar
      el(
        'div',
        { className: 'relative' },
        el(
          'span',
          { className: 'absolute inset-y-0 start-3.5 flex items-center text-[#0284C7] dark:text-[#38BDF8] pointer-events-none' },
          svgIcon('search', 'w-4 h-4')
        ),
        quickServiceSearch
      ),

      servicesGridContainer
    );
  }

  // Leaf Level: Packages / Products inside activeNode
  const activeProducts = products.filter((p) => Number(p.category_id) === Number(activeNode.id));

  const packagesContainer = el('div', { className: 'space-y-4' });
  const packageGridClass = getPackageSquareGridClass();

  const renderLevel3Packages = () => {
    clear(packagesContainer);
    const q = level3SearchQuery.trim().toLowerCase();
    const filtered = activeProducts.filter((p) => {
      if (level3AvailFilter === 'available' && !isProductAvailable(p)) return false;
      if (!q) return true;
      return `${p.name_ar} ${p.name_en} ${p.description_ar || ''} ${p.description_en || ''}`
        .toLowerCase()
        .includes(q);
    });

    packagesContainer.appendChild(
      el(
        'div',
        { className: 'flex items-center justify-between' },
        el('h2', {
          className: 'text-base sm:text-lg font-bold text-slate-900 dark:text-white',
          text: t(lang, 'packagesHeading'),
        }),
        el('span', {
          className: 'text-xs font-mono-num text-[#0284C7] dark:text-[#38BDF8] font-semibold',
          text: `${filtered.length} ${t(lang, 'packagesCount')}`,
        })
      )
    );

    if (filtered.length > 0) {
      packagesContainer.appendChild(
        el(
          'div',
          { className: packageGridClass },
          ...filtered.map((p) =>
            renderSquarePackageTile(p, activeNode.image_url || inheritedFallbackImg)
          )
        )
      );
    } else {
      packagesContainer.appendChild(
        el('p', {
          className: 'text-sm text-slate-500 dark:text-slate-400 py-8 text-center',
          text: t(lang, 'noProductsFound'),
        })
      );
    }
  };

  renderLevel3Packages();

  const packageSearchInput = el('input', {
    type: 'search',
    value: level3SearchQuery,
    placeholder: t(lang, 'quickPackageSearch'),
    className:
      'w-full rounded-xl border border-sky-200 dark:border-slate-800 bg-white dark:bg-[#111827] ps-10 pe-4 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9] shadow-sm',
    onInput: (e) => {
      level3SearchQuery = e.target.value;
      renderLevel3Packages();
    },
  });

  const availButtonsContainer = el('div', { className: 'flex items-center gap-2 shrink-0' });
  const renderAvailButtons = () => {
    clear(availButtonsContainer);
    for (const opt of [
      { id: 'all', label: t(lang, 'filterAllItems') },
      { id: 'available', label: t(lang, 'filterAvailableOnly') },
    ]) {
      availButtonsContainer.appendChild(
        el('button', {
          type: 'button',
          className: `px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
            level3AvailFilter === opt.id
              ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-xs'
              : 'es-sky-card text-slate-700 dark:text-slate-200 hover:text-[#0284C7]'
          }`,
          text: opt.label,
          onClick: () => {
            level3AvailFilter = opt.id;
            renderAvailButtons();
            renderLevel3Packages();
          },
        })
      );
    }
  };
  renderAvailButtons();

  return el(
    'div',
    { className: 'space-y-6' },
    buildAncestorsBreadcrumb(),

    // Active Game / Category Header Banner
    el(
      'div',
      { className: 'rounded-2xl es-sky-banner p-4 sm:p-5 flex items-center justify-between gap-4 flex-wrap' },
      el(
        'div',
        { className: 'flex items-center gap-4 min-w-0 flex-1' },
        el(
          'div',
          { className: 'w-20 sm:w-24 aspect-[16/10] rounded-xl overflow-hidden shrink-0 shadow-sm bg-white/90 dark:bg-[#0B0F17]' },
          renderFullBleedCover(
            activeNode.image_url || inheritedFallbackImg,
            lang === 'ar' ? activeNode.name_ar : activeNode.name_en,
            activeNode.icon_key || 'gamepad',
            '',
            { fit: 'contain' }
          )
        ),
        el(
          'div',
          { className: 'min-w-0' },
          el('h1', {
            className: 'text-lg sm:text-xl font-bold text-white',
            text: lang === 'ar' ? activeNode.name_ar : activeNode.name_en,
          }),
          el('p', {
            className: 'text-xs sm:text-sm text-sky-100 mt-1 line-clamp-2',
            text: lang === 'ar' ? activeNode.description_ar : activeNode.description_en,
          })
        )
      ),
      parentNode
        ? el(
            'button',
            {
              type: 'button',
              className:
                'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/20 hover:bg-white/30 dark:bg-[#0B0F17]/75 dark:hover:bg-[#111827] border border-white/30 dark:border-slate-700 text-xs font-bold text-white transition-colors cursor-pointer shrink-0',
              onClick: () =>
                navigate('category', {
                  categoryId: rootCategory.id,
                  subcategoryId: Number(parentNode.id) === Number(rootCategory.id) ? null : parentNode.id,
                }),
            },
            svgIcon(lang === 'ar' ? 'chevron-right' : 'chevron-left', 'w-4 h-4'),
            el('span', { text: lang === 'ar' ? parentNode.name_ar : parentNode.name_en })
          )
        : null
    ),

    // Sibling categories quick switcher strip at current depth
    siblingCategories.length > 1
      ? el(
          'div',
          { className: 'flex items-center gap-2 overflow-x-auto pb-1' },
          ...siblingCategories.map((sub) =>
            el('button', {
              type: 'button',
              className: `px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                Number(activeNode.id) === Number(sub.id)
                  ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-xs'
                  : 'es-sky-card text-slate-700 dark:text-slate-200 hover:text-[#0284C7] dark:hover:text-white'
              }`,
              text: lang === 'ar' ? sub.name_ar : sub.name_en,
              onClick: () => {
                level3SearchQuery = '';
                navigate('category', { categoryId: rootCategory.id, subcategoryId: sub.id });
              },
            })
          )
        )
      : null,

    // Quick Package Filter Bar
    el(
      'div',
      { className: 'flex flex-col sm:flex-row sm:items-center gap-2.5' },
      el(
        'div',
        { className: 'relative flex-1' },
        el(
          'span',
          { className: 'absolute inset-y-0 start-3.5 flex items-center text-[#0284C7] dark:text-[#38BDF8] pointer-events-none' },
          svgIcon('search', 'w-4 h-4')
        ),
        packageSearchInput
      ),
      availButtonsContainer
    ),

    packagesContainer
  );
}

export function renderProductOrderView() {
  const { lang, selectedProduct: product, currency, settings, user } = state;
  if (!product) return renderStorefrontHome();

  const rates = settings.exchange_rates || { USD: 1 };
  const name = lang === 'ar' ? product.name_ar : product.name_en;
  const desc = lang === 'ar' ? product.description_ar : product.description_en;
  const delivery = lang === 'ar' ? product.delivery_time_ar : product.delivery_time_en;
  const unitLabel = lang === 'ar' ? product.unit_label_ar : product.unit_label_en;
  const coverUrl = resolveProductImage(product);
  const available = isProductAvailable(product);

  let requiredFields = [];
  try {
    requiredFields = JSON.parse(product.required_fields_json || '[]');
  } catch {
    requiredFields = [];
  }

  const unitPriceUsd = Number(product.effective_price_usd ?? product.price_usd ?? 0);

  // Parse qty_values_json configuration:
  // 'null' -> fixed package (qty=1), array -> discrete allowed quantities (including decimals), {min,max} -> range
  const SAFE_MAX_INT_QTY = 1000000000000;
  const clampQtyBound = (raw, fallback, minFloor = 1, allowDecimal = false) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      const fb = Number(fallback);
      return Math.min(SAFE_MAX_INT_QTY, Math.max(minFloor, allowDecimal ? fb : Math.floor(fb)));
    }
    return Math.min(SAFE_MAX_INT_QTY, Math.max(minFloor, allowDecimal ? n : Math.floor(n)));
  };
  let qtyMode = 'range';
  let discreteQtyValues = [];
  let hasDecimalRange = false;
  let rangeMin = clampQtyBound(product.min_qty, 1, 1);
  let rangeMax = clampQtyBound(product.max_qty, Math.max(rangeMin, 100), rangeMin);
  const rawQvStr = String(product.qty_values_json ?? '').trim();
  if (rawQvStr === 'null') {
    qtyMode = 'fixed';
    rangeMin = 1;
    rangeMax = 1;
  } else if (rawQvStr) {
    try {
      const parsedQv = JSON.parse(rawQvStr);
      if (parsedQv === null) {
        qtyMode = 'fixed';
        rangeMin = 1;
        rangeMax = 1;
      } else if (Array.isArray(parsedQv)) {
        const nums = parsedQv
          .map((v) => Number(v))
          .filter((n) => Number.isFinite(n) && n > 0 && n <= SAFE_MAX_INT_QTY);
        if (nums.length > 0) {
          qtyMode = 'discrete';
          discreteQtyValues = Array.from(new Set(nums));
          rangeMin = discreteQtyValues[0];
          rangeMax = discreteQtyValues[discreteQtyValues.length - 1];
        }
      } else if (parsedQv && typeof parsedQv === 'object') {
        const rawMin = Number(parsedQv.min ?? parsedQv.min_qty ?? rangeMin);
        const rawMax = Number(parsedQv.max ?? parsedQv.max_qty ?? rangeMax);
        hasDecimalRange =
          (Number.isFinite(rawMin) && !Number.isInteger(rawMin)) ||
          (Number.isFinite(rawMax) && !Number.isInteger(rawMax));
        const pMin = clampQtyBound(rawMin, rangeMin, hasDecimalRange ? 0.01 : 1, hasDecimalRange);
        const pMax = clampQtyBound(rawMax, Math.max(pMin, rangeMax), pMin, hasDecimalRange);
        rangeMin = pMin;
        rangeMax = pMax;
      }
    } catch {
      // fallback to numeric range
    }
  }

  let quantity = qtyMode === 'fixed' ? 1 : qtyMode === 'discrete' ? discreteQtyValues[0] : rangeMin;
  const fieldInputs = {};
  const userBalanceUsd = Number(user?.balance_usd ?? 0);

  const totalDisplay = el('span', {
    className: 'text-xl font-bold font-mono-num text-[#0284C7] dark:text-[#38BDF8]',
    text: formatMoney(unitPriceUsd * quantity, currency, rates),
  });

  const usdSubDisplay = el('span', {
    className: 'text-xs font-mono-num text-slate-500 dark:text-slate-400',
    text: `(${formatUsdPrecise(unitPriceUsd * quantity)} USD)`,
  });

  const balanceValueDisplay = el('span', {
    className: `text-base font-bold font-mono-num ${
      user
        ? 'text-emerald-600 dark:text-emerald-400'
        : 'text-slate-500 dark:text-slate-400'
    }`,
    text: user
      ? formatMoney(userBalanceUsd, currency, rates)
      : lang === 'ar'
        ? 'غير مسجل'
        : 'Sign in',
  });

  const insufficientBalanceAlert = el(
    'div',
    {
      className:
        'hidden rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 flex items-center justify-center gap-2 text-xs font-bold text-rose-600 dark:text-rose-300',
    },
    svgIcon('alert', 'w-4 h-4 shrink-0'),
    el('span', { text: lang === 'ar' ? 'رصيد غير كافٍ' : 'Insufficient balance' })
  );

  const qtyInput = el('input', {
    type: 'number',
    min: rangeMin,
    max: rangeMax,
    step: hasDecimalRange ? 'any' : '1',
    value: quantity,
    disabled: !available || qtyMode !== 'range',
    className:
      'w-24 text-center rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] py-2 text-sm font-bold font-mono-num text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0EA5E9] disabled:opacity-50',
    onInput: (e) => {
      const parsedVal = Number(e.target.value);
      const val = hasDecimalRange
        ? (Number.isFinite(parsedVal) && parsedVal > 0 ? parsedVal : rangeMin)
        : Math.floor(parsedVal || rangeMin);
      quantity = Math.max(rangeMin, Math.min(rangeMax, val));
      updateTotal();
    },
  });

  function updateTotal() {
    const total = unitPriceUsd * quantity;
    const isInsufficient = Boolean(user) && total - userBalanceUsd > 1e-6;
    totalDisplay.textContent = formatMoney(total, currency, rates);
    usdSubDisplay.textContent = `(${formatUsdPrecise(total)} USD)`;
    totalDisplay.className = `text-xl font-bold font-mono-num ${
      isInsufficient
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-[#0284C7] dark:text-[#38BDF8]'
    }`;
    insufficientBalanceAlert.classList.toggle('hidden', !isInsufficient);
  }
  updateTotal();

  const discreteBtnsContainer = el('div', { className: 'flex flex-wrap gap-2' });
  const renderDiscreteQtyButtons = () => {
    clear(discreteBtnsContainer);
    for (const val of discreteQtyValues) {
      const isSelected = Number(quantity) === Number(val);
      discreteBtnsContainer.appendChild(
        el('button', {
          type: 'button',
          disabled: !available,
          className: `px-3.5 py-2 rounded-xl text-xs font-bold font-mono-num transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 ${
            isSelected
              ? 'bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] text-white shadow-sm ring-2 ring-sky-300/60'
              : 'es-sky-card text-slate-800 dark:text-slate-100 hover:border-[#0EA5E9]'
          }`,
          text: String(val),
          onClick: () => {
            quantity = val;
            updateTotal();
            renderDiscreteQtyButtons();
          },
        })
      );
    }
  };
  if (qtyMode === 'discrete') {
    renderDiscreteQtyButtons();
  }

  const errorBanner = el('div', {
    className:
      'hidden rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-300',
  });

  let isSubmittingOrder = false;
  const inlineSubmitBtn = el('button', {
    type: 'submit',
    disabled: !available,
    className:
      'w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-[#0284C7] to-[#0EA5E9] hover:opacity-95 disabled:from-slate-400 disabled:to-slate-500 disabled:cursor-not-allowed text-white text-sm font-semibold shadow-sm shadow-sky-600/25 transition-all cursor-pointer',
    text: !available
      ? t(lang, 'unavailableNow')
      : user
        ? t(lang, 'confirmPurchase')
        : t(lang, 'loginToPurchase'),
  });

  const handleOrderSubmit = async (e) => {
    e.preventDefault();
    if (isSubmittingOrder) return;
    errorBanner.classList.add('hidden');

    if (!available) {
      showToast(t(lang, 'unavailableNotice'), 'error');
      return;
    }

    if (!user) {
      navigate('register');
      return;
    }

    const customerInputs = {};
    for (const f of requiredFields) {
      customerInputs[f.key] = fieldInputs[f.key]?.value?.trim() || '';
    }

    const targetKey = normalizeTargetInputsKey(customerInputs);
    const cooldownKey = targetKey ? `${user.id}:${product.id}:${targetKey}` : '';
    if (cooldownKey) {
      const existingExpiry = Number(orderCooldownMap.get(cooldownKey) || 0);
      if (existingExpiry > Date.now()) {
        showOrderCooldownToast({
          lang,
          expiresAtMs: existingExpiry,
          durationMs: 2000,
        });
        return;
      }
    }

    isSubmittingOrder = true;
    inlineSubmitBtn.disabled = true;
    // UI-only transient feedback: decoupled from API/provider request & response flow
    showOrderDispatchedToast({ lang });

    try {
      const res = await apiFetch('/api/orders', {
        method: 'POST',
        body: {
          product_id: product.id,
          quantity,
          customer_inputs: customerInputs,
        },
      });
      if (cooldownKey && res?.order?.status !== 'rejected') {
        orderCooldownMap.set(cooldownKey, Date.now() + 40000);
      }
      setState({
        user: res.user,
        modal: { type: 'order-receipt', data: res.order },
      });
      showToast(t(lang, 'orderConfirmedTitle'), 'success');
    } catch (err) {
      if ((err.code === 'ORDER_COOLDOWN_ACTIVE' || err.status === 429) && cooldownKey) {
        const ms = Math.max(
          1000,
          Number(err.data?.cooldown_expires_in_ms || Number(err.data?.retry_after_seconds || 40) * 1000)
        );
        const expAt = Date.now() + ms;
        orderCooldownMap.set(cooldownKey, expAt);
        showOrderCooldownToast({
          lang,
          expiresAtMs: expAt,
          remainingSeconds: err.data?.retry_after_seconds || 40,
          durationMs: 2000,
        });
        return;
      }
      errorBanner.textContent = err.message;
      errorBanner.classList.remove('hidden');
      setState({ modal: { type: 'order-failed', data: { message: err.message } } });
    } finally {
      isSubmittingOrder = false;
      if (inlineSubmitBtn.isConnected) inlineSubmitBtn.disabled = !available;
    }
  };

  return el(
    'div',
    { className: 'space-y-6' },
    el(
      'button',
      {
        type: 'button',
        className:
          'inline-flex items-center gap-1.5 text-xs font-semibold text-[#0284C7] dark:text-[#38BDF8] hover:underline cursor-pointer',
        onClick: () => {
          const targetCat = product.category_id || state.selectedSubcategoryId || state.selectedCategoryId;
          const chain = targetCat ? getCategoryAncestors(state.categories, targetCat) : [];
          if (chain.length > 0) {
            const root = chain[0];
            navigate('category', {
              categoryId: root.id,
              subcategoryId: Number(targetCat) !== Number(root.id) ? targetCat : null,
              product: null,
            });
          } else {
            navigate('store', { product: null });
          }
        },
      },
      svgIcon(lang === 'ar' ? 'chevron-right' : 'chevron-left', 'w-4 h-4'),
      el('span', { text: t(lang, 'backToCategory') })
    ),

    el(
      'div',
      { className: 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start' },
      // Left/Start Product Details Card
      el(
        'div',
        {
          className: 'lg:col-span-5 rounded-2xl es-sky-card overflow-hidden',
        },
        el(
          'div',
          { className: 'w-full aspect-[16/9] overflow-hidden bg-sky-50/70 dark:bg-[#0B0F17]' },
          renderFullBleedCover(coverUrl, name, 'package', '', { fit: 'contain' })
        ),
        el(
          'div',
          { className: 'p-6 space-y-5' },
          el(
            'div',
            { className: 'space-y-2' },
            el('p', {
              className: 'text-xs font-medium text-slate-500 dark:text-slate-400',
              text: `${lang === 'ar' ? product.category_name_ar : product.category_name_en} · ${delivery}`,
            }),
            el('h1', {
              className: 'text-xl font-bold text-slate-900 dark:text-white',
              text: name,
            }),
            el(
              'div',
              { className: 'flex items-center gap-1.5 text-xs font-semibold' },
              el('span', {
                className: `w-2 h-2 rounded-full ${available ? 'bg-emerald-500' : 'bg-rose-500'}`,
              }),
              el('span', {
                className: available
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400',
                text: available ? t(lang, 'availableForPurchase') : t(lang, 'unavailableNow'),
              })
            )
          ),
          renderSafeRichText(
            el('div', {
              className: 'text-sm text-slate-600 dark:text-slate-300 leading-relaxed space-y-1',
            }),
            desc
          ),
          el(
            'div',
            {
              className:
                'pt-4 border-t border-sky-100 dark:border-slate-800 grid grid-cols-2 gap-4 text-xs',
            },
            el(
              'div',
              {},
              el('p', { className: 'text-slate-500 dark:text-slate-400', text: t(lang, 'price') }),
              el(
                'div',
                { className: 'flex flex-wrap items-baseline gap-2 mt-0.5' },
                el('p', {
                  className: 'text-base font-bold font-mono-num text-[#0284C7] dark:text-[#38BDF8]',
                  text: `${formatMoney(unitPriceUsd, currency, rates)} / ${unitLabel}`,
                }),
                Number(product.base_price_usd ?? product.price_usd ?? 0) > unitPriceUsd
                  ? el('span', {
                      className: 'text-xs font-mono-num text-slate-400 dark:text-slate-500 line-through',
                      text: formatMoney(Number(product.base_price_usd ?? product.price_usd ?? 0), currency, rates),
                    })
                  : null
              )
            ),
            el(
              'div',
              {},
              el('p', {
                className: 'text-slate-500 dark:text-slate-400',
                text: t(lang, 'deliveryTime'),
              }),
              el('p', {
                className: 'text-sm font-semibold text-slate-900 dark:text-white mt-0.5',
                text: delivery,
              })
            )
          )
        )
      ),

      // Right/End Order Form Module
      el(
        'form',
        {
          className: 'lg:col-span-7 rounded-2xl es-sky-card p-6 space-y-5',
          onSubmit: handleOrderSubmit,
        },
        errorBanner,

        !available
          ? el('div', {
              className:
                'rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-semibold text-rose-700 dark:text-rose-300',
              text: t(lang, 'unavailableNotice'),
            })
          : null,

        // Dynamic Required Customer Fields
        ...requiredFields.map((field) => {
          const input = el('input', {
            type: field.type || 'text',
            required: Boolean(field.required),
            disabled: !available,
            placeholder: lang === 'ar' ? field.placeholder_ar : field.placeholder_en,
            className:
              'w-full rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#0EA5E9] disabled:opacity-50',
          });
          fieldInputs[field.key] = input;
          return el(
            'div',
            { className: 'space-y-1.5' },
            el('label', {
              className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
              text: lang === 'ar' ? field.label_ar : field.label_en,
            }),
            input
          );
        }),

        // Quantity Selector (Fixed / Discrete Pills / Range Stepper)
        qtyMode === 'fixed'
          ? el(
              'div',
              { className: 'space-y-1.5' },
              el('label', {
                className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
                text: t(lang, 'quantity'),
              }),
              el('div', {
                className:
                  'inline-flex items-center gap-2 rounded-xl border border-sky-200 dark:border-slate-700 bg-sky-50 dark:bg-[#0B0F17] px-3.5 py-2 text-xs font-bold text-[#0284C7] dark:text-[#38BDF8]',
                text: lang === 'ar' ? 'باقة ثابتة — الكمية: 1' : 'Fixed Package — Qty: 1',
              })
            )
          : qtyMode === 'discrete'
            ? el(
                'div',
                { className: 'space-y-2' },
                el('label', {
                  className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
                  text: lang === 'ar' ? 'اختر الكمية المتاحة:' : 'Select Allowed Quantity:',
                }),
                discreteBtnsContainer
              )
            : el(
                'div',
                { className: 'space-y-1.5' },
                el('label', {
                  className: 'block text-xs font-semibold text-slate-700 dark:text-slate-200',
                  text: `${t(lang, 'quantity')} (${rangeMin} - ${rangeMax})`,
                }),
                el(
                  'div',
                  { className: 'flex items-center gap-2' },
                  el('button', {
                    type: 'button',
                    disabled: !available,
                    className:
                      'w-10 h-10 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-base font-bold text-slate-800 dark:text-white hover:bg-sky-50 dark:hover:border-[#0EA5E9] cursor-pointer disabled:opacity-50',
                    text: '-',
                    onClick: () => {
                      const next = hasDecimalRange ? Number((quantity - 1).toFixed(4)) : quantity - 1;
                      quantity = Math.max(rangeMin, next);
                      qtyInput.value = quantity;
                      updateTotal();
                    },
                  }),
                  qtyInput,
                  el('button', {
                    type: 'button',
                    disabled: !available,
                    className:
                      'w-10 h-10 rounded-xl border border-sky-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-base font-bold text-slate-800 dark:text-white hover:bg-sky-50 dark:hover:border-[#0EA5E9] cursor-pointer disabled:opacity-50',
                    text: '+',
                    onClick: () => {
                      const next = hasDecimalRange ? Number((quantity + 1).toFixed(4)) : quantity + 1;
                      quantity = Math.min(rangeMax, next);
                      qtyInput.value = quantity;
                      updateTotal();
                    },
                  })
                )
              ),

        // Total & Balance Summary Box (Blue Branded)
        el(
          'div',
          {
            className:
              'rounded-2xl bg-sky-50/80 dark:bg-[#0B0F17] border border-sky-200 dark:border-sky-800/60 p-4 space-y-2.5',
          },
          el(
            'div',
            { className: 'flex items-center justify-between gap-4' },
            el('span', {
              className: 'text-sm font-semibold text-slate-800 dark:text-white',
              text: lang === 'ar' ? 'الإجمالي:' : 'Total:',
            }),
            el('div', { className: 'text-end' }, totalDisplay, el('div', {}, usdSubDisplay))
          ),
          el(
            'div',
            { className: 'flex items-center justify-between gap-4 pt-2 border-t border-sky-100 dark:border-slate-800' },
            el('span', {
              className: 'text-sm font-semibold text-slate-800 dark:text-white',
              text: lang === 'ar' ? 'رصيدك:' : 'Your Balance:',
            }),
            balanceValueDisplay
          )
        ),

        insufficientBalanceAlert,

        // Primary Confirm CTA
        inlineSubmitBtn
      )
    ),

    (() => {
      const siblingPackages = (state.products || []).filter(
        (p) => Number(p.category_id) === Number(product.category_id)
      );
      if (siblingPackages.length <= 1) return null;
      return el(
        'section',
        { className: 'space-y-3.5 pt-2' },
        el(
          'div',
          { className: 'flex items-center justify-between' },
          el('h2', {
            className: 'text-base sm:text-lg font-bold text-slate-900 dark:text-white',
            text: t(lang, 'packagesHeading'),
          }),
          el('span', {
            className: 'text-xs font-mono-num text-[#0284C7] dark:text-[#38BDF8] font-semibold',
            text: `${siblingPackages.length} ${t(lang, 'packagesCount')}`,
          })
        ),
        el(
          'div',
          { className: getPackageSquareGridClass() },
          ...siblingPackages.map((pkg) =>
            renderSquarePackageTile(pkg, coverUrl, { selected: Number(pkg.id) === Number(product.id) })
          )
        )
      );
    })()
  );
}
