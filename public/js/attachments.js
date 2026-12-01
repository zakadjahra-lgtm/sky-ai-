/** Browser-side preparation of attachments: images (resized), PDFs and text files. */

export const MAX_ATTACHMENTS = 8;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 200_000;
const MAX_DIMENSION = 2000;
const IMAGE_OK = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|js|mjs|cjs|ts|tsx|jsx|py|html?|css|scss|xml|svg|ya?ml|toml|ini|log|sql|sh|bash|java|c|h|cpp|hpp|cs|go|rs|rb|php|swift|kt|lua|r|tex)$/i;

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const canvasToBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

async function prepareImage(file) {
  const bitmap = await createImageBitmap(file); // rejects for formats the browser cannot decode
  const { width, height } = bitmap;
  const needsResize = Math.max(width, height) > MAX_DIMENSION || file.size > 4 * 1024 * 1024 || !IMAGE_OK.has(file.type);

  let blob = file;
  let mediaType = file.type;
  if (needsResize) {
    const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // JPEG has no alpha
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    blob = await canvasToBlob(canvas, 'image/jpeg', 0.85);
    mediaType = 'image/jpeg';
  }
  if (!blob || blob.size > MAX_IMAGE_BYTES) {
    bitmap.close?.();
    return { ok: false, reason: 'attachTooLarge' };
  }

  const thumb = document.createElement('canvas');
  const k = 96 / Math.max(width, height);
  thumb.width = Math.max(1, Math.round(width * Math.min(1, k)));
  thumb.height = Math.max(1, Math.round(height * Math.min(1, k)));
  const tctx = thumb.getContext('2d');
  tctx.fillStyle = '#fff';
  tctx.fillRect(0, 0, thumb.width, thumb.height);
  tctx.drawImage(bitmap, 0, 0, thumb.width, thumb.height);
  bitmap.close?.();

  return {
    ok: true,
    attachment: {
      kind: 'image',
      name: file.name || 'image',
      mediaType,
      data: await blobToBase64(blob),
      size: blob.size,
      preview: thumb.toDataURL('image/jpeg', 0.7),
    },
  };
}

/**
 * Turn a File into an attachment. caps = { vision, pdf } from the active provider.
 * Returns { ok: true, attachment } or { ok: false, reason: <i18n key> }.
 */
export async function prepareFile(file, caps = {}) {
  const name = file.name || 'file';

  if (file.type.startsWith('image/')) {
    if (caps.vision === false) return { ok: false, reason: 'attachNoVision' };
    try {
      return await prepareImage(file);
    } catch {
      return { ok: false, reason: 'attachUnsupported' };
    }
  }

  if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) {
    if (caps.pdf === false) return { ok: false, reason: 'attachNoPdf' };
    if (file.size > MAX_PDF_BYTES) return { ok: false, reason: 'attachTooLarge' };
    return { ok: true, attachment: { kind: 'pdf', name, mediaType: 'application/pdf', data: await blobToBase64(file), size: file.size } };
  }

  if (file.type.startsWith('text/') || /json|xml|javascript/.test(file.type) || TEXT_EXT.test(name)) {
    if (file.size > MAX_TEXT_CHARS * 4) return { ok: false, reason: 'attachTooLarge' };
    const text = await file.text();
    if (text.includes('\u0000')) return { ok: false, reason: 'attachUnsupported' };
    if (text.length > MAX_TEXT_CHARS) return { ok: false, reason: 'attachTooLarge' };
    if (!text.trim()) return { ok: false, reason: 'attachUnsupported' };
    return { ok: true, attachment: { kind: 'text', name, text, size: file.size } };
  }

  return { ok: false, reason: 'attachUnsupported' };
}

/** The small, storage-friendly version kept in the saved chat (no base64 payloads). */
export const persistable = (a) => ({
  kind: a.kind,
  name: a.name,
  size: a.size,
  ...(a.kind === 'image' ? { preview: a.preview, mediaType: a.mediaType } : {}),
  ...(a.kind === 'text' ? { text: a.text } : {}),
});

export const formatSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
