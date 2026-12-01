/** Validation and per-provider conversion of user attachments (images, PDFs, text files). */
import { ProviderError } from './errors.js';

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const LIMITS = {
  imageBytes: 5 * 1024 * 1024,
  pdfBytes: 10 * 1024 * 1024,
  textChars: 200_000,
  perMessage: 8,
  total: 12,
  totalBase64Chars: 24_000_000,
};

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const cleanName = (n) => String(n ?? 'file').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) || 'file';

export class AttachmentError extends Error {}

/** Returns a sanitized copy of the attachments list, or throws AttachmentError. */
export function validateAttachments(list, tally) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new AttachmentError('attachments must be an array');
  if (list.length > LIMITS.perMessage) throw new AttachmentError(`At most ${LIMITS.perMessage} attachments per message`);

  return list.map((a) => {
    if (!a || typeof a !== 'object') throw new AttachmentError('Invalid attachment');
    const name = cleanName(a.name);
    tally.count += 1;
    if (tally.count > LIMITS.total) throw new AttachmentError(`At most ${LIMITS.total} attachments per conversation`);

    if (a.kind === 'text') {
      if (typeof a.text !== 'string' || !a.text) throw new AttachmentError(`"${name}": empty text file`);
      if (a.text.length > LIMITS.textChars) throw new AttachmentError(`"${name}" is too large (max ${LIMITS.textChars} characters)`);
      tally.chars += a.text.length;
      return { kind: 'text', name, text: a.text };
    }

    if (a.kind === 'image' || a.kind === 'pdf') {
      const mediaType = a.kind === 'pdf' ? 'application/pdf' : a.mediaType;
      if (a.kind === 'image' && !IMAGE_TYPES.has(mediaType)) throw new AttachmentError(`"${name}": unsupported image type`);
      if (typeof a.data !== 'string' || !B64.test(a.data)) throw new AttachmentError(`"${name}": invalid data`);
      const bytes = Math.floor((a.data.length * 3) / 4);
      const max = a.kind === 'pdf' ? LIMITS.pdfBytes : LIMITS.imageBytes;
      if (bytes > max) throw new AttachmentError(`"${name}" is too large (max ${Math.round(max / 1048576)} MB)`);
      tally.b64 += a.data.length;
      if (tally.b64 > LIMITS.totalBase64Chars) throw new AttachmentError('Attachments are too large in total');
      return { kind: a.kind, name, mediaType, data: a.data };
    }
    throw new AttachmentError(`"${name}": unknown attachment kind`);
  });
}

const fileBlock = (a) => `[Attached file: ${a.name}]\n\n${a.text}`;

/** Message -> Anthropic message (already-structured content passes through untouched). */
export function toAnthropicMessage(m) {
  if (Array.isArray(m.content) || !m.attachments?.length) return { role: m.role, content: m.content };
  const blocks = [];
  for (const a of m.attachments) {
    if (a.kind === 'image') blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } });
    else if (a.kind === 'pdf') blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, title: a.name });
    else blocks.push({ type: 'text', text: fileBlock(a) });
  }
  if (m.content) blocks.push({ type: 'text', text: m.content });
  return { role: m.role, content: blocks };
}

/** Message -> OpenAI chat message (images as data URLs, text files inlined). */
export function toOpenAIMessage(m) {
  if (!m.attachments?.length) return { role: m.role, content: m.content };
  if (m.attachments.some((a) => a.kind === 'pdf')) {
    throw new ProviderError(400, 'This provider does not accept PDF files. Attach text or images instead.');
  }
  const text = [...m.attachments.filter((a) => a.kind === 'text').map(fileBlock), m.content].filter(Boolean).join('\n\n');
  const parts = [{ type: 'text', text: text || '(see attached image)' }];
  for (const a of m.attachments) {
    if (a.kind === 'image') parts.push({ type: 'image_url', image_url: { url: `data:${a.mediaType};base64,${a.data}` } });
  }
  return { role: m.role, content: parts.length === 1 ? parts[0].text : parts };
}
