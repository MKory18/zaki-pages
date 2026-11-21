// The library pictures a conversation may show: only those the owner linked to the product being talked about, of the
// kind asked for, and never one this conversation already showed. Ids and paths are resolved here; the model never
// sees a link and cannot name one.
import { all } from './db.ts';
import { IMAGES_PER_CHAT, MEDIA_KINDS, parseImages, type ChatImage, type MediaKind } from '../shared/chat-images.ts';

/** Library ids this conversation already showed. */
export function sentImageIds(sessionId: string): Set<string> {
  const out = new Set<string>();
  for (const r of all('SELECT images FROM chat_messages WHERE session_id=? AND images IS NOT NULL', sessionId)) for (const i of parseImages(r.images)) out.add(i.id);
  return out;
}

/** Per kind: how many the product has, and how many this conversation has not shown yet. */
export function photoCounts(workspaceId: string, productId: string, sessionId?: string): Record<MediaKind, { total: number; unsent: number }> {
  const sent = sessionId ? sentImageIds(sessionId) : new Set<string>();
  const out = Object.fromEntries(MEDIA_KINDS.map((k) => [k, { total: 0, unsent: 0 }])) as Record<MediaKind, { total: number; unsent: number }>;
  if (!productId) return out;
  for (const r of all('SELECT id, kind FROM media WHERE workspace_id=? AND product_id=? AND kind IN (\'product\',\'review\')', workspaceId, productId)) {
    const c = out[r.kind as MediaKind];
    c.total++;
    if (!sent.has(r.id)) c.unsent++;
  }
  return out;
}

export type Pick = { images: ChatImage[] } | { error: 'none' | 'all_sent' | 'chat_limit' };

/** Up to `count` pictures of this product and kind that this conversation has not shown, oldest first (the owner's order of upload). */
export function pickImages(workspaceId: string, productId: string, kind: MediaKind, count: number, sessionId: string): Pick {
  if (!productId) return { error: 'none' };
  const sent = sentImageIds(sessionId);
  const room = IMAGES_PER_CHAT - sent.size;
  const rows = all('SELECT id, url, caption, kind, width, height FROM media WHERE workspace_id=? AND product_id=? AND kind=? ORDER BY created_at, id', workspaceId, productId, kind);
  if (!rows.length) return { error: 'none' };
  const fresh = rows.filter((r) => !sent.has(r.id));
  if (!fresh.length) return { error: 'all_sent' };
  if (room <= 0) return { error: 'chat_limit' };
  return { images: fresh.slice(0, Math.min(count, room)).map((r) => ({ id: r.id, url: r.url, caption: r.caption ?? '', kind, w: Number(r.width), h: Number(r.height) })) };
}
