// Unified client-side HTML5 Canvas image compression & resizing utility for JOZEF CARD

export function formatFileSize(bytes) {
  const size = Math.max(0, Number(bytes || 0));
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function estimateBase64Bytes(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return 0;
  const b64 = dataUrl.slice(commaIdx + 1);
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة الصورة المضغوطة'));
    reader.readAsDataURL(blob);
  });
}

async function loadImageSource(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close?.(),
      };
    } catch {
      // fallback to HTMLImageElement below
    }
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width || 512,
        height: img.naturalHeight || img.height || 512,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('تعذر قراءة ملف الصورة'));
    };
    img.src = objectUrl;
  });
}

/**
 * Unified HTML5 <canvas> compressor converting selected images to WebP.
 * - mode: 'card' (categories, products, badges, icons, logos) -> max 512x512, quality 0.80
 * - mode: 'slider' (sliders, banners, wide proofs) -> max 1280px, quality 0.82
 * Preserves aspect ratio cleanly and generates instant preview + size stats.
 *
 * @param {File} file
 * @param {{ mode?: 'card' | 'slider', maxWidth?: number, maxHeight?: number, quality?: number }} options
 */
export async function compressImageToWebp(file, options = {}) {
  if (!file) throw new Error('لم يتم اختيار ملف');

  const mode = options.mode === 'slider' ? 'slider' : 'card';
  const defaultMax = mode === 'slider' ? 1280 : 512;
  const maxWidth = Number(options.maxWidth || defaultMax);
  const maxHeight = Number(options.maxHeight || defaultMax);
  const quality = Number(options.quality || (mode === 'slider' ? 0.82 : 0.8));

  const originalSize = Number(file.size || 0);
  const loaded = await loadImageSource(file);

  try {
    const srcW = Math.max(1, loaded.width);
    const srcH = Math.max(1, loaded.height);
    const scale = Math.min(1, maxWidth / srcW, maxHeight / srcH);
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      throw new Error('تعذر تهيئة Canvas لضغط الصورة');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(loaded.source, 0, 0, targetW, targetH);

    let blob = await new Promise((resolve) => {
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob((b) => resolve(b), 'image/webp', quality);
      } else {
        resolve(null);
      }
    });

    let mimeType = 'image/webp';
    let formatLabel = 'WebP';
    let dataUrl = '';

    if (blob && blob.type === 'image/webp') {
      dataUrl = await blobToDataUrl(blob);
    } else {
      dataUrl = canvas.toDataURL('image/webp', quality);
      if (!dataUrl.startsWith('data:image/webp')) {
        blob = await new Promise((resolve) => {
          if (typeof canvas.toBlob === 'function') {
            canvas.toBlob((b) => resolve(b), 'image/jpeg', quality);
          } else {
            resolve(null);
          }
        });
        dataUrl = blob ? await blobToDataUrl(blob) : canvas.toDataURL('image/jpeg', quality);
        mimeType = 'image/jpeg';
        formatLabel = 'JPEG';
      }
    }

    const compressedSize = blob ? blob.size : estimateBase64Bytes(dataUrl);
    const previewUrl = blob ? URL.createObjectURL(blob) : dataUrl;
    const beforeLabel = formatFileSize(originalSize);
    const afterLabel = formatFileSize(compressedSize);

    return {
      blob,
      dataUrl,
      previewUrl,
      originalSize,
      compressedSize,
      beforeLabel,
      afterLabel,
      width: targetW,
      height: targetH,
      mimeType,
      formatLabel,
      summaryAr: `تم ضغط الصورة تلقائياً: ${beforeLabel} ← ${afterLabel} (${formatLabel} · ${targetW}×${targetH})`,
      summaryEn: `Compressed: ${beforeLabel} → ${afterLabel} (${formatLabel} · ${targetW}×${targetH})`,
    };
  } finally {
    loaded.cleanup();
  }
}

export const compressImageFile = compressImageToWebp;
