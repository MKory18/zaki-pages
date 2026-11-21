// Pictures the assistant sends in a chat: photos of the product and customers' reviews, from «مكتبة الصور» only.
// Pure, shared by the server (tool, storage, relay) and read by the tests.

export const MEDIA_KINDS = ['product', 'review'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export const KIND_AR: Record<MediaKind, string> = { product: 'صورة المنتج', review: 'رأي عميل' };
/** The caption the assistant may say with a picture. */
export const CAPTION_MAX = 120;
/** Pictures in one message, and in one whole conversation. */
export const IMAGES_PER_SEND = 4;
export const IMAGES_PER_CHAT = 12;

/** One picture as a chat line keeps it: a library id, its public path (/m/…), and what the owner wrote. */
export interface ChatImage { id: string; url: string; caption: string; kind: MediaKind; w: number; h: number }

export const isKind = (v: unknown): v is MediaKind => typeof v === 'string' && (MEDIA_KINDS as readonly string[]).includes(v);

/** What the model reads in place of the pictures: never a link. */
export const imagesPlaceholder = (n: number, kind: MediaKind) => `[أرسلت ${n} ${n === 1 ? 'صورة' : 'صور'}: ${KIND_AR[kind]}]`;

/** A stored `images` column, read defensively: anything unreadable is no pictures. Only library paths survive. */
export function parseImages(raw: unknown): ChatImage[] {
  if (typeof raw !== 'string' || !raw) return [];
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.filter((x) => x && typeof x.id === 'string' && typeof x.url === 'string' && /^\/m\/[\w./-]+$/.test(x.url) && !x.url.includes('..'))
    .slice(0, IMAGES_PER_SEND)
    .map((x) => ({ id: x.id, url: x.url, caption: typeof x.caption === 'string' ? x.caption.slice(0, CAPTION_MAX) : '', kind: isKind(x.kind) ? x.kind : 'product', w: Number(x.w) || 0, h: Number(x.h) || 0 }));
}

/** The pictures as the customer's window draws them. */
export const publicImages = (imgs: ChatImage[]) => imgs.map((i) => ({ url: i.url, caption: i.caption, w: i.w, h: i.h }));

/** Absolute links on the public host, for readers outside the page (the OMS inbox). */
export const absoluteUrls = (imgs: ChatImage[], publicBase: string) => imgs.map((i) => `${publicBase}${i.url}`);

/** The line of text an OMS that knows nothing of pictures still shows: the captions, then one link per picture. */
export function imagesText(imgs: ChatImage[], publicBase: string): string {
  const kind = imgs[0]?.kind ?? 'product';
  const captions = [...new Set(imgs.map((i) => i.caption.trim()).filter(Boolean))];
  return [`📷 ${imgs.length === 1 ? 'صورة' : `${imgs.length} صور`} (${KIND_AR[kind]})`, ...captions, ...absoluteUrls(imgs, publicBase)].join('\n');
}
