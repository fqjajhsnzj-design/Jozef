// Safe Vanilla JS DOM helpers (never injects untrusted HTML)

export function isSafeHref(url, allowHash = true) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (allowHash && trimmed.startsWith('#')) return true;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeImagePreviewUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (isSafeHref(trimmed, false)) return true;
  if (/^blob:(https?:\/\/[^/\s]+|null)\/[A-Za-z0-9-]+$/i.test(trimmed) || trimmed.startsWith('blob:')) {
    return true;
  }
  return /^data:image\/(webp|png|jpeg|jpg|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed);
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);

  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;

      if (key === 'className' || key === 'class') {
        node.className = String(value);
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dk, dv] of Object.entries(value)) {
          if (dv !== undefined && dv !== null) {
            node.dataset[dk] = String(dv);
          }
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        const eventName = key.slice(2).toLowerCase();
        node.addEventListener(eventName, value);
      } else if (key === 'href') {
        node.setAttribute('href', isSafeHref(String(value), true) ? String(value) : '#');
      } else if (key === 'src') {
        node.setAttribute('src', isSafeImagePreviewUrl(String(value)) ? String(value) : '');
      } else if (key === 'value') {
        node.value = String(value);
      } else if (key === 'checked') {
        node.checked = Boolean(value);
      } else if (key === 'disabled') {
        node.disabled = Boolean(value);
      } else if (key === 'required') {
        if (value) node.setAttribute('required', '');
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }

  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else if (child instanceof Node) {
      node.appendChild(child);
    }
  }

  return node;
}

export function clear(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

const ALLOWED_RICH_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'P', 'BR', 'DIV', 'SPAN', 'FONT']);
const SAFE_COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|[a-zA-Z]{3,20})$/;
const SAFE_ALIGN_RE = /^(left|right|center|justify|start|end)$/;

function sanitizeRichNode(srcNode) {
  if (srcNode.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(srcNode.textContent || '');
  }
  if (srcNode.nodeType !== Node.ELEMENT_NODE) return null;

  const tag = srcNode.tagName.toUpperCase();
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT') {
    return null;
  }

  if (!ALLOWED_RICH_TAGS.has(tag)) {
    const frag = document.createDocumentFragment();
    for (const child of Array.from(srcNode.childNodes)) {
      const cleanChild = sanitizeRichNode(child);
      if (cleanChild) frag.appendChild(cleanChild);
    }
    return frag;
  }

  const targetTag = tag === 'FONT' ? 'span' : tag.toLowerCase();
  const cleanEl = document.createElement(targetTag);

  if (tag === 'FONT') {
    const c = srcNode.getAttribute('color') || '';
    if (SAFE_COLOR_RE.test(c.trim())) {
      cleanEl.style.color = c.trim();
    }
  }

  const rawStyle = srcNode.style;
  if (rawStyle) {
    if (rawStyle.color && SAFE_COLOR_RE.test(rawStyle.color.trim())) {
      cleanEl.style.color = rawStyle.color.trim();
    }
    if (rawStyle.textAlign && SAFE_ALIGN_RE.test(rawStyle.textAlign.trim())) {
      cleanEl.style.textAlign = rawStyle.textAlign.trim();
    }
    if (rawStyle.fontWeight === 'bold' || rawStyle.fontWeight === '700') {
      cleanEl.style.fontWeight = '700';
    }
    if (rawStyle.fontStyle === 'italic') {
      cleanEl.style.fontStyle = 'italic';
    }
    if (rawStyle.textDecoration && rawStyle.textDecoration.includes('underline')) {
      cleanEl.style.textDecoration = 'underline';
    }
  }

  for (const child of Array.from(srcNode.childNodes)) {
    const cleanChild = sanitizeRichNode(child);
    if (cleanChild) cleanEl.appendChild(cleanChild);
  }
  return cleanEl;
}

export function renderSafeRichText(container, htmlOrText) {
  clear(container);
  const raw = String(htmlOrText || '');
  if (!raw.trim()) return container;

  if (!raw.includes('<')) {
    container.textContent = raw;
    return container;
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(raw, 'text/html');
  for (const child of Array.from(doc.body.childNodes)) {
    const clean = sanitizeRichNode(child);
    if (clean) container.appendChild(clean);
  }
  return container;
}

export function stripRichHtml(htmlOrText) {
  const raw = String(htmlOrText || '');
  if (!raw.includes('<')) return raw;
  const parser = new DOMParser();
  const doc = parser.parseFromString(raw, 'text/html');
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}

