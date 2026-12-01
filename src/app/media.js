import { isSafeHref } from './dom.js';

export const R2_PUBLIC_BASE_URL = '';

const prefetchedUrls = new Set();

export function resolveFastMediaUrl(rawUrl, settings = null) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';

  const configuredBase = String(settings?.r2_public_url || R2_PUBLIC_BASE_URL)
    .trim()
    .replace(/\/+$/, '');

  // If media is stored as /media/... and public R2 CDN is available, serve straight from R2 CDN
  if (url.startsWith('/media/') && configuredBase && configuredBase.startsWith('https://')) {
    return `${configuredBase}${url}`;
  }

  return url;
}

export function prefetchPriorityImages(urls = [], maxItems = 6) {
  if (typeof document === 'undefined' || !document.head) return;
  const list = Array.isArray(urls) ? urls : [];
  let added = 0;

  for (const raw of list) {
    if (added >= maxItems) break;
    const resolved = resolveFastMediaUrl(raw);
    if (!resolved || !isSafeHref(resolved, false) || prefetchedUrls.has(resolved)) continue;
    prefetchedUrls.add(resolved);

    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.href = resolved;
    if (resolved.startsWith('https://')) {
      link.crossOrigin = 'anonymous';
    }
    document.head.appendChild(link);
    added += 1;
  }
}
