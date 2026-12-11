const SVG_NS = 'http://www.w3.org/2000/svg';

function makeSvg(viewBox, className, shapes) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);

  for (const [tag, attrs] of shapes) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, String(v));
    }
    svg.appendChild(child);
  }
  return svg;
}

let brandUidCounter = 0;

export function brandMark(className = 'w-8 h-8') {
  const uid = `jzf_${++brandUidCounter}`;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);

  const defs = document.createElementNS(SVG_NS, 'defs');

  const shieldGrad = document.createElementNS(SVG_NS, 'linearGradient');
  shieldGrad.setAttribute('id', `${uid}_shield`);
  shieldGrad.setAttribute('x1', '12');
  shieldGrad.setAttribute('y1', '8');
  shieldGrad.setAttribute('x2', '52');
  shieldGrad.setAttribute('y2', '58');
  shieldGrad.setAttribute('gradientUnits', 'userSpaceOnUse');
  for (const [offset, color] of [
    ['0%', '#38BDF8'],
    ['45%', '#0EA5E9'],
    ['100%', '#0284C7'],
  ]) {
    const stop = document.createElementNS(SVG_NS, 'stop');
    stop.setAttribute('offset', offset);
    stop.setAttribute('stop-color', color);
    shieldGrad.appendChild(stop);
  }

  const wingGrad = document.createElementNS(SVG_NS, 'linearGradient');
  wingGrad.setAttribute('id', `${uid}_wing`);
  wingGrad.setAttribute('x1', '4');
  wingGrad.setAttribute('y1', '20');
  wingGrad.setAttribute('x2', '60');
  wingGrad.setAttribute('y2', '36');
  wingGrad.setAttribute('gradientUnits', 'userSpaceOnUse');
  for (const [offset, color] of [
    ['0%', '#7DD3FC'],
    ['50%', '#0EA5E9'],
    ['100%', '#38BDF8'],
  ]) {
    const stop = document.createElementNS(SVG_NS, 'stop');
    stop.setAttribute('offset', offset);
    stop.setAttribute('stop-color', color);
    wingGrad.appendChild(stop);
  }

  defs.appendChild(shieldGrad);
  defs.appendChild(wingGrad);
  svg.appendChild(defs);

  // Stylized transparent-background sky-blue wings behind the shield
  const leftWing = document.createElementNS(SVG_NS, 'path');
  leftWing.setAttribute(
    'd',
    'M14 21L4 17.5C5.2 21.8 8.3 24.7 12.2 26L5.8 26.8C7.6 30.2 10.6 32.3 14.3 33.1L14 21Z'
  );
  leftWing.setAttribute('fill', `url(#${uid}_wing)`);
  leftWing.setAttribute('opacity', '0.92');

  const rightWing = document.createElementNS(SVG_NS, 'path');
  rightWing.setAttribute(
    'd',
    'M50 21L60 17.5C58.8 21.8 55.7 24.7 51.8 26L58.2 26.8C56.4 30.2 53.4 32.3 49.7 33.1L50 21Z'
  );
  rightWing.setAttribute('fill', `url(#${uid}_wing)`);
  rightWing.setAttribute('opacity', '0.92');

  // Central Ocean-to-Sky Blue shield
  const shield = document.createElementNS(SVG_NS, 'path');
  shield.setAttribute('d', 'M32 7L51 14.5V31.5C51 44.2 42.5 53 32 57.5C21.5 53 13 44.2 13 31.5V14.5L32 7Z');
  shield.setAttribute('fill', `url(#${uid}_shield)`);
  shield.setAttribute('stroke', '#BAE6FD');
  shield.setAttribute('stroke-width', '1.8');
  shield.setAttribute('stroke-linejoin', 'round');

  // Inner metallic facet highlight along top-left shield rim
  const innerRim = document.createElementNS(SVG_NS, 'path');
  innerRim.setAttribute('d', 'M32 10.5L47.5 16.6V31.2C47.5 41.8 40.5 49.4 32 53.3C23.5 49.4 16.5 41.8 16.5 31.2V16.6L32 10.5Z');
  innerRim.setAttribute('stroke', '#E0F2FE');
  innerRim.setAttribute('stroke-opacity', '0.35');
  innerRim.setAttribute('stroke-width', '1');
  innerRim.setAttribute('fill', 'none');

  // Crisp lightning spark at top crest
  const spark = document.createElementNS(SVG_NS, 'path');
  spark.setAttribute('d', 'M33.2 12.2L29.1 17.6H32.1L30.8 21.8L35 16.2H32L33.2 12.2Z');
  spark.setAttribute('fill', '#E0F2FE');

  // Crisp geometric JZF monogram paths centered inside shield
  const letters = document.createElementNS(SVG_NS, 'path');
  letters.setAttribute(
    'd',
    'M23.2 26V35.2C23.2 37.5 21.8 38.8 19.7 38.8C18.1 38.8 17 37.9 16.7 36.6 M27.4 26H35.6L27.4 38.5H35.8 M39.6 38.5V26H46.6 M39.6 32H45.1'
  );
  letters.setAttribute('stroke', '#FFFFFF');
  letters.setAttribute('stroke-width', '2.8');
  letters.setAttribute('stroke-linecap', 'round');
  letters.setAttribute('stroke-linejoin', 'round');

  svg.appendChild(leftWing);
  svg.appendChild(rightWing);
  svg.appendChild(shield);
  svg.appendChild(innerRim);
  svg.appendChild(spark);
  svg.appendChild(letters);
  return svg;
}

export function svgIcon(name, className = 'w-5 h-5') {
  const icons = {
    menu: [
      ['line', { x1: 4, y1: 7, x2: 20, y2: 7 }],
      ['line', { x1: 4, y1: 12, x2: 20, y2: 12 }],
      ['line', { x1: 4, y1: 17, x2: 20, y2: 17 }],
    ],
    x: [
      ['line', { x1: 18, y1: 6, x2: 6, y2: 18 }],
      ['line', { x1: 6, y1: 6, x2: 18, y2: 18 }],
    ],
    eye: [
      ['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z' }],
      ['circle', { cx: 12, cy: 12, r: 3 }],
    ],
    'eye-off': [
      ['path', { d: 'M9.88 9.88a3 3 0 1 0 4.24 4.24' }],
      ['path', { d: 'M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68' }],
      ['path', { d: 'M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61' }],
      ['line', { x1: 2, y1: 2, x2: 22, y2: 22 }],
    ],
    home: [
      ['path', { d: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1V10Z' }],
    ],
    orders: [
      ['path', { d: 'M6 2h12l2 5v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7l2-5Z' }],
      ['line', { x1: 4, y1: 7, x2: 20, y2: 7 }],
      ['path', { d: 'M9 12h6M9 16h4' }],
    ],
    wallet: [
      ['path', { d: 'M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5' }],
      ['circle', { cx: 17, cy: 13, r: 1 }],
    ],
    'plus-circle': [
      ['circle', { cx: 12, cy: 12, r: 9 }],
      ['line', { x1: 12, y1: 8, x2: 12, y2: 16 }],
      ['line', { x1: 8, y1: 12, x2: 16, y2: 12 }],
    ],
    sun: [
      ['circle', { cx: 12, cy: 12, r: 4 }],
      ['path', { d: 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41' }],
    ],
    moon: [
      ['path', { d: 'M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z' }],
    ],
    globe: [
      ['circle', { cx: 12, cy: 12, r: 9 }],
      ['path', { d: 'M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18' }],
    ],
    key: [
      ['circle', { cx: 7.5, cy: 15.5, r: 4.5 }],
      ['path', { d: 'm21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3' }],
    ],
    book: [
      ['path', { d: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20' }],
    ],
    copy: [
      ['rect', { x: 9, y: 9, width: 12, height: 12, rx: 2 }],
      ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }],
    ],
    refresh: [
      ['path', { d: 'M21 12a9 9 0 1 1-3-6.7L21 8' }],
      ['path', { d: 'M21 3v5h-5' }],
    ],
    search: [
      ['circle', { cx: 11, cy: 11, r: 7 }],
      ['line', { x1: 21, y1: 21, x2: 16.65, y2: 16.65 }],
    ],
    'chevron-left': [['polyline', { points: '15 18 9 12 15 6' }]],
    'chevron-right': [['polyline', { points: '9 18 15 12 9 6' }]],
    'chevron-down': [['polyline', { points: '6 9 12 15 18 9' }]],
    'chevron-up': [['polyline', { points: '18 15 12 9 6 15' }]],
    check: [['polyline', { points: '20 6 9 17 4 12' }]],
    'arrow-left-right': [
      ['path', { d: 'M8 3 4 7l4 4' }],
      ['path', { d: 'M4 7h16' }],
      ['path', { d: 'm16 21 4-4-4-4' }],
      ['path', { d: 'M20 17H4' }],
    ],
    shield: [
      ['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z' }],
    ],
    'log-out': [
      ['path', { d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4' }],
      ['polyline', { points: '16 17 21 12 16 7' }],
      ['line', { x1: 21, y1: 12, x2: 9, y2: 12 }],
    ],
    send: [
      ['path', { d: 'm22 2-7 20-4-9-9-4Z' }],
      ['path', { d: 'M22 2 11 13' }],
    ],
    gamepad: [
      ['rect', { x: 2, y: 6, width: 20, height: 12, rx: 4 }],
      ['path', { d: 'M6 12h4M8 10v4M15 11h.01M18 13h.01' }],
    ],
    coins: [
      ['circle', { cx: 9, cy: 10, r: 6 }],
      ['path', { d: 'M16.5 9.5a6 6 0 1 1-4.5 9.9' }],
    ],
    message: [
      ['path', { d: 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z' }],
    ],
    wifi: [
      ['path', { d: 'M5 12.55a11 11 0 0 1 14 0M8.5 16.05a6 6 0 0 1 7 0M12 20h.01' }],
    ],
    'credit-card': [
      ['rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }],
      ['line', { x1: 2, y1: 10, x2: 22, y2: 10 }],
    ],
    share: [
      ['circle', { cx: 18, cy: 5, r: 3 }],
      ['circle', { cx: 6, cy: 12, r: 3 }],
      ['circle', { cx: 18, cy: 19, r: 3 }],
      ['line', { x1: 8.6, y1: 13.5, x2: 15.4, y2: 17.5 }],
      ['line', { x1: 15.4, y1: 6.5, x2: 8.6, y2: 10.5 }],
    ],
    'badge-check': [
      ['path', { d: 'M12 2l2.4 2.2 3.3-.2 1 3.1 2.9 1.6-.9 3.2.9 3.2-2.9 1.6-1 3.1-3.3-.2L12 22l-2.4-2.2-3.3.2-1-3.1-2.9-1.6.9-3.2-.9-3.2 2.9-1.6 1-3.1 3.3.2L12 2Z' }],
      ['path', { d: 'm9 12 2 2 4-4' }],
    ],
    'user-check': [
      ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
      ['circle', { cx: 9, cy: 7, r: 4 }],
      ['polyline', { points: '16 11 18 13 22 9' }],
    ],
    laptop: [
      ['rect', { x: 3, y: 4, width: 18, height: 12, rx: 2 }],
      ['line', { x1: 2, y1: 20, x2: 22, y2: 20 }],
    ],
    server: [
      ['rect', { x: 2, y: 3, width: 20, height: 8, rx: 2 }],
      ['rect', { x: 2, y: 13, width: 20, height: 8, rx: 2 }],
      ['line', { x1: 6, y1: 7, x2: 6.01, y2: 7 }],
      ['line', { x1: 6, y1: 17, x2: 6.01, y2: 17 }],
    ],
    grid: [
      ['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1 }],
      ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1 }],
      ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1 }],
      ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1 }],
    ],
    'check-circle': [
      ['circle', { cx: 12, cy: 12, r: 9 }],
      ['path', { d: 'm9 12 2 2 4-4' }],
    ],
    info: [
      ['circle', { cx: 12, cy: 12, r: 9 }],
      ['line', { x1: 12, y1: 16, x2: 12, y2: 12 }],
      ['line', { x1: 12, y1: 8, x2: 12.01, y2: 8 }],
    ],
    'external-link': [
      ['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }],
      ['polyline', { points: '15 3 21 3 21 9' }],
      ['line', { x1: 10, y1: 14, x2: 21, y2: 3 }],
    ],
    edit: [
      ['path', { d: 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7' }],
      ['path', { d: 'M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z' }],
    ],
    trash: [
      ['polyline', { points: '3 6 5 6 21 6' }],
      ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }],
    ],
    package: [
      ['path', { d: 'M16.5 9.4 7.55 4.24' }],
      ['path', { d: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z' }],
      ['polyline', { points: '3.27 6.96 12 12.01 20.73 6.96' }],
      ['line', { x1: 12, y1: 22.08, x2: 12, y2: 12 }],
    ],
    alert: [
      ['path', { d: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z' }],
      ['line', { x1: 12, y1: 9, x2: 12, y2: 13 }],
      ['line', { x1: 12, y1: 17, x2: 12.01, y2: 17 }],
    ],
    wrench: [
      ['path', { d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z' }],
    ],
    layers: [
      ['polygon', { points: '12 2 2 7 12 12 22 7 12 2' }],
      ['polyline', { points: '2 17 12 22 22 17' }],
      ['polyline', { points: '2 12 12 17 22 12' }],
    ],
    plus: [
      ['line', { x1: 12, y1: 5, x2: 12, y2: 19 }],
      ['line', { x1: 5, y1: 12, x2: 19, y2: 12 }],
    ],
    bell: [
      ['path', { d: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9' }],
      ['path', { d: 'M13.73 21a2 2 0 0 1-3.46 0' }],
    ],
    users: [
      ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
      ['circle', { cx: 9, cy: 7, r: 4 }],
      ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }],
      ['path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }],
    ],
    award: [
      ['circle', { cx: 12, cy: 8, r: 6 }],
      ['path', { d: 'M15.477 12.89 17 22l-5-3-5 3 1.523-9.11' }],
    ],
    gift: [
      ['polyline', { points: '20 12 20 22 4 22 4 12' }],
      ['rect', { x: 2, y: 7, width: 20, height: 5 }],
      ['line', { x1: 12, y1: 22, x2: 12, y2: 7 }],
      ['path', { d: 'M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z' }],
      ['path', { d: 'M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z' }],
    ],
    upload: [
      ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
      ['polyline', { points: '17 8 12 3 7 8' }],
      ['line', { x1: 12, y1: 3, x2: 12, y2: 15 }],
    ],
    code: [
      ['polyline', { points: '16 18 22 12 16 6' }],
      ['polyline', { points: '8 6 2 12 8 18' }],
    ],
    'git-branch': [
      ['line', { x1: 6, y1: 3, x2: 6, y2: 15 }],
      ['circle', { cx: 18, cy: 6, r: 3 }],
      ['circle', { cx: 6, cy: 18, r: 3 }],
      ['path', { d: 'M18 9a9 9 0 0 1-9 9' }],
    ],
    crown: [
      ['path', { d: 'm2 4 3 12h14l3-12-6 7-4-7-4 7-6-7zm3 16h14' }],
    ],
    lock: [
      ['rect', { x: 3, y: 11, width: 18, height: 11, rx: 2 }],
      ['path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' }],
    ],
    link: [
      ['path', { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' }],
      ['path', { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' }],
    ],
    zap: [
      ['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }],
    ],
    scale: [
      ['path', { d: 'm16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z' }],
      ['path', { d: 'm2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z' }],
      ['path', { d: 'M7 21h10' }],
      ['path', { d: 'M12 3v18' }],
      ['path', { d: 'M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2' }],
    ],
    fingerprint: [
      ['path', { d: 'M2 12C2 6.5 6.5 2 12 2a10 10 0 0 1 8 4' }],
      ['path', { d: 'M5 19.5C5.5 18 6 15 6 12c0-.7.12-1.37.34-2' }],
      ['path', { d: 'M17.29 21.02c.12-.6.43-2.3.5-3.02' }],
      ['path', { d: 'M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4' }],
      ['path', { d: 'M8.65 22c.21-.66.45-1.32.57-2' }],
      ['path', { d: 'M14 13.12c0 2.38 0 6.38-1 8.88' }],
      ['path', { d: 'M2 16h.01' }],
      ['path', { d: 'M21.8 16c.2-2 .131-5.354 0-6' }],
      ['path', { d: 'M9 6.8a6 6 0 0 1 9 5.2c0 .47 0 1.17-.02 2' }],
    ],
    ban: [
      ['circle', { cx: 12, cy: 12, r: 10 }],
      ['path', { d: 'm4.9 4.9 14.2 14.2' }],
    ],
    'trending-up': [
      ['polyline', { points: '22 7 13.5 15.5 8.5 10.5 2 17' }],
      ['polyline', { points: '16 7 22 7 22 13' }],
    ],
    clock: [
      ['circle', { cx: 12, cy: 12, r: 10 }],
      ['polyline', { points: '12 6 12 12 16 14' }],
    ],
    list: [
      ['line', { x1: 8, y1: 6, x2: 21, y2: 6 }],
      ['line', { x1: 8, y1: 12, x2: 21, y2: 12 }],
      ['line', { x1: 8, y1: 18, x2: 21, y2: 18 }],
      ['line', { x1: 3, y1: 6, x2: 3.01, y2: 6 }],
      ['line', { x1: 3, y1: 12, x2: 3.01, y2: 12 }],
      ['line', { x1: 3, y1: 18, x2: 3.01, y2: 18 }],
    ],
  };

  return makeSvg('0 0 24 24', className, icons[name] || icons.grid);
}
