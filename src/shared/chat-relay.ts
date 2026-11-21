// The body of one relay into the OMS inbox «رسائل اللاندينج» (contracts/oms-lp.v1.md §11), built from a conversation
// as it is stored here. Pure, so the shape the OMS reads is held by a unit test.
import { absoluteUrls, imagesText, parseImages } from './chat-images.ts';

export interface RelaySession { id: string; mode: string; order_number: string | null; order_json: string }
export interface RelayPage { id: string; slug: string; name: string; product_id: string | null }
/** `images`: the stored pictures of a line the assistant sent as pictures (chat_messages.images), else absent or null. */
export interface RelayLine { id: number | bigint; role: string; shown: string; at: number; images?: string | null }

const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function relayBody(s: RelaySession, page: RelayPage | null | undefined, lines: RelayLine[], publicBase: string) {
  let o: { items?: { productId?: string; name?: string }[]; customer?: { name?: string; phone?: string } } = {};
  try { o = JSON.parse(s.order_json); } catch { /* an unreadable order: the thread goes without it */ }
  // An intake conversation carries a placeholder number until the OMS gives the order a real one.
  const placed = s.mode === 'confirm' && typeof s.order_number === 'string' && !!s.order_number && !s.order_number.startsWith('draft-');
  return {
    sessionId: s.id,
    mode: s.mode === 'confirm' ? 'confirm' : 'intake',
    page: page ? { id: page.id, slug: page.slug, name: page.name, url: `${publicBase}/lp/${page.slug}` } : null,
    productId: clean(page?.product_id ?? o.items?.[0]?.productId, 64),
    productName: clean(o.items?.[0]?.name, 300),
    orderNumber: placed ? s.order_number : null,
    customerName: clean(o.customer?.name, 120),
    customerPhone: clean(o.customer?.phone, 40),
    // Only words: the customer's and the assistant's. A tool call is never a line (the caller reads shown lines only).
    // A line of pictures: its text is the captions and one public link per picture (what an OMS that knows nothing of
    // pictures still shows), plus `images`, the same links, for one that draws them (optional, §11).
    messages: lines.map((m) => {
      const imgs = parseImages(m.images);
      const base = { id: String(m.id), role: m.role === 'user' ? 'customer' : 'bot', at: new Date(m.at).toISOString() };
      return imgs.length
        ? { ...base, text: imagesText(imgs, publicBase).slice(0, 4000), images: absoluteUrls(imgs, publicBase) }
        : { ...base, text: String(m.shown).slice(0, 4000) };
    }),
  };
}
