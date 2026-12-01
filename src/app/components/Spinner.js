import { el, isSafeImagePreviewUrl } from '../dom.js';
import { t } from '../i18n.js';
import { brandMark } from '../icons.js';
import { resolveFastMediaUrl } from '../media.js';
import { getCachedSiteLogoUrl, state } from '../state.js';
import { DEFAULT_PROJECT_THEME } from '../themeConfig.js';

let spinnerUidCounter = 0;

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined && val !== null) {
      node.setAttribute(key, String(val));
    }
  }
  return node;
}

function addStop(grad, offset, color, opacity = 1) {
  const attrs = { offset, 'stop-color': color };
  if (opacity < 1) attrs['stop-opacity'] = opacity;
  grad.appendChild(svgEl('stop', attrs));
}

function create3DBlueGemSvg(uid, { x, y, rotateDeg = 0, scale = 1, delaySec = 0 }) {
  const outer = svgEl('g', {
    transform: `translate(${x}, ${y}) rotate(${rotateDeg}) scale(${scale})`,
  });

  const pulse = svgEl('g', {
    class: 'extra-gem-glint',
    filter: `url(#${uid}-gemShadow)`,
  });
  pulse.style.animationDelay = `${delaySec}s`;

  // Base 3D octagonal gemstone silhouette (deep cherry ruby bezel)
  pulse.appendChild(
    svgEl('polygon', {
      points: '0,-8.5 6.8,-4.2 7.8,1.8 4.4,7.6 -4.4,7.6 -7.8,1.8 -6.8,-4.2',
      fill: `url(#${uid}-gemBase)`,
      stroke: '#9F1239',
      'stroke-width': '0.75',
      'stroke-linejoin': 'round',
    })
  );

  // Upper-left rose crown facet (light source top-left)
  pulse.appendChild(
    svgEl('polygon', {
      points: '0,-8.5 -6.8,-4.2 -3.4,-1.8 0,-4.4',
      fill: `url(#${uid}-gemLeftCrown)`,
    })
  );

  // Upper-right bright cherry-pink crown facet
  pulse.appendChild(
    svgEl('polygon', {
      points: '0,-8.5 6.8,-4.2 3.4,-1.8 0,-4.4',
      fill: '#FDA4AF',
    })
  );

  // Left-side luminous bezel facet
  pulse.appendChild(
    svgEl('polygon', {
      points: '-6.8,-4.2 -7.8,1.8 -2.4,3.4 -3.4,-1.8',
      fill: '#E11D48',
    })
  );

  // Right-side deep ruby bezel facet
  pulse.appendChild(
    svgEl('polygon', {
      points: '6.8,-4.2 7.8,1.8 2.4,3.4 3.4,-1.8',
      fill: `url(#${uid}-gemRightFacet)`,
    })
  );

  // Bottom-left medium cherry pavilion facet
  pulse.appendChild(
    svgEl('polygon', {
      points: '-7.8,1.8 -4.4,7.6 0,7.6 -2.4,3.4',
      fill: '#BE123C',
    })
  );

  // Bottom-right deep crimson pavilion facet
  pulse.appendChild(
    svgEl('polygon', {
      points: '7.8,1.8 4.4,7.6 0,7.6 2.4,3.4',
      fill: `url(#${uid}-gemBottomFacet)`,
    })
  );

  // Bottom-center keel facet for 3D depth
  pulse.appendChild(
    svgEl('polygon', {
      points: '-2.4,3.4 2.4,3.4 0,7.6',
      fill: '#881337',
      opacity: '0.88',
    })
  );

  // Raised central 3D gem table with crisp inner light bevel
  pulse.appendChild(
    svgEl('polygon', {
      points: '0,-4.4 3.4,-1.8 2.4,3.4 -2.4,3.4 -3.4,-1.8',
      fill: `url(#${uid}-gemTable)`,
      stroke: '#FFFFFF',
      'stroke-opacity': '0.78',
      'stroke-width': '0.5',
      'stroke-linejoin': 'round',
    })
  );

  // Diagonal specular glint across table facet
  pulse.appendChild(
    svgEl('polygon', {
      points: '-1.9,-2.7 0.7,-3.6 2.1,-1.5 -1.4,0.4',
      fill: '#FFFFFF',
      opacity: '0.52',
    })
  );

  // Tiny 4-point star sparkle on upper-left crown edge
  pulse.appendChild(
    svgEl('path', {
      d: 'M -2.7,-5.8 L -2.3,-4.7 L -1.2,-4.3 L -2.3,-3.9 L -2.7,-2.8 L -3.1,-3.9 L -4.2,-4.3 L -3.1,-4.7 Z',
      fill: '#FFFFFF',
      opacity: '0.92',
    })
  );

  outer.appendChild(pulse);
  return outer;
}

export function renderJosefCardSpinnerSvg({ logoUrl = '', sizePx = null } = {}) {
  const uid = `esSpin_${++spinnerUidCounter}`;
  const candidateLogo =
    logoUrl ||
    state.settings?.site_logo_url ||
    getCachedSiteLogoUrl() ||
    DEFAULT_PROJECT_THEME?.logoUrl ||
    '';
  const safeLogo =
    candidateLogo && isSafeImagePreviewUrl(candidateLogo)
      ? resolveFastMediaUrl(candidateLogo, state.settings)
      : '';

  const svg = svgEl('svg', {
    viewBox: '0 0 160 160',
    class: 'extra-spinner-ring w-full h-full overflow-visible',
    'aria-hidden': 'true',
  });

  const defs = svgEl('defs');

  // Soft 3D drop shadow filter for orbiting gems
  const gemShadow = svgEl('filter', {
    id: `${uid}-gemShadow`,
    x: '-45%',
    y: '-45%',
    width: '190%',
    height: '190%',
  });
  gemShadow.appendChild(
    svgEl('feDropShadow', {
      dx: '0',
      dy: '1.6',
      stdDeviation: '1.5',
      'flood-color': '#9F1239',
      'flood-opacity': '0.38',
    })
  );
  defs.appendChild(gemShadow);

  // Deep Cherry Red gradient for main orbital ring arc
  const arcGrad = svgEl('linearGradient', {
    id: `${uid}-arcGrad`,
    x1: '0%',
    y1: '15%',
    x2: '100%',
    y2: '85%',
  });
  addStop(arcGrad, '0%', '#881337');
  addStop(arcGrad, '52%', 'var(--es-spinner-arc, #BE123C)');
  addStop(arcGrad, '100%', '#E11D48');
  defs.appendChild(arcGrad);

  // 3D Gem gradients (Blush rose highlight -> Bright cherry -> Deep ruby)
  const gemBase = svgEl('linearGradient', { id: `${uid}-gemBase`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  addStop(gemBase, '0%', '#FFE4E6');
  addStop(gemBase, '45%', 'var(--es-spinner-gem, #E11D48)');
  addStop(gemBase, '100%', '#881337');
  defs.appendChild(gemBase);

  const gemLeftCrown = svgEl('linearGradient', { id: `${uid}-gemLeftCrown`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  addStop(gemLeftCrown, '0%', '#FFFFFF');
  addStop(gemLeftCrown, '55%', '#FFE4E6');
  addStop(gemLeftCrown, '100%', '#FECDD3');
  defs.appendChild(gemLeftCrown);

  const gemTable = svgEl('linearGradient', { id: `${uid}-gemTable`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  addStop(gemTable, '0%', '#FFF1F2');
  addStop(gemTable, '45%', '#FDA4AF');
  addStop(gemTable, '100%', '#BE123C');
  defs.appendChild(gemTable);

  const gemRightFacet = svgEl('linearGradient', { id: `${uid}-gemRightFacet`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  addStop(gemRightFacet, '0%', '#E11D48');
  addStop(gemRightFacet, '100%', '#9F1239');
  defs.appendChild(gemRightFacet);

  const gemBottomFacet = svgEl('linearGradient', { id: `${uid}-gemBottomFacet`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  addStop(gemBottomFacet, '0%', '#BE123C');
  addStop(gemBottomFacet, '100%', '#4C0519');
  defs.appendChild(gemBottomFacet);

  svg.appendChild(defs);

  // Curved Deep Sky Blue crescent arc (252 deg sweep, open top crest for the 3 gems)
  svg.appendChild(
    svgEl('circle', {
      cx: '80',
      cy: '80',
      r: '54',
      fill: 'none',
      stroke: `url(#${uid}-arcGrad)`,
      'stroke-width': '5.2',
      'stroke-linecap': 'round',
      'stroke-dasharray': '237.5 340',
      transform: 'rotate(-36 80 80)',
    })
  );

  // 3 faceted 3D Blue Gems orbiting along the top opening of the Deep Sky Blue ring
  svg.appendChild(create3DBlueGemSvg(uid, { x: 51.4, y: 34.2, rotateDeg: -32, scale: 0.9, delaySec: 0 }));
  svg.appendChild(create3DBlueGemSvg(uid, { x: 80, y: 26, rotateDeg: 0, scale: 1.12, delaySec: 0.24 }));
  svg.appendChild(create3DBlueGemSvg(uid, { x: 108.6, y: 34.2, rotateDeg: 32, scale: 0.9, delaySec: 0.48 }));

  const hasExplicitSize = typeof sizePx === 'number' && Number.isFinite(sizePx) && sizePx > 0;

  return el(
    'div',
    {
      className: `relative flex items-center justify-center shrink-0 select-none ${
        hasExplicitSize ? '' : 'w-28 h-28 sm:w-32 sm:h-32'
      }`.trim(),
      style: hasExplicitSize ? { width: `${sizePx}px`, height: `${sizePx}px` } : undefined,
    },
    svg,
    el(
      'div',
      {
        className: 'absolute inset-[24%] flex items-center justify-center pointer-events-none',
      },
      safeLogo
        ? el('img', {
            src: safeLogo,
            alt: state.settings?.store_name || 'JOZEF CARD',
            loading: 'eager',
            decoding: 'async',
            className: 'max-w-full max-h-full object-contain drop-shadow-[0_2px_8px_rgba(190,18,60,0.22)]',
          })
        : brandMark('w-9 h-9 text-[var(--es-spinner-arc,#BE123C)] dark:text-rose-400 drop-shadow-[0_2px_8px_rgba(190,18,60,0.28)]')
    )
  );
}

export function renderSpinnerOverlay() {
  if (state.loadingCount <= 0) return null;

  return el(
    'div',
    {
      className:
        'fixed inset-0 z-50 flex items-center justify-center bg-white/30 dark:bg-slate-950/35 backdrop-blur-[1.5px] pointer-events-auto',
      role: 'status',
      'aria-live': 'polite',
    },
    renderJosefCardSpinnerSvg(),
    el('span', {
      className: 'sr-only',
      text: t(state.lang, 'loadingText'),
    })
  );
}
