// The body of one relay into the OMS inbox «رسائل اللاندينج» (contracts/oms-lp.v1.md §11), built from a conversation
// as it is stored here. Pure, so the shape the OMS reads is held by a unit test.

export interface RelaySession { id: string; mode: string; order_number: string | null; order_json: string }
export interface RelayPage { id: string; slug: string; name: string; product_id: string | null }
export interface RelayLine { id: number | bigint; role: string; shown: string; at: number }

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
    messages: lines.map((m) => ({ id: String(m.id), role: m.role === 'user' ? 'customer' : 'bot', text: String(m.shown).slice(0, 4000), at: new Date(m.at).toISOString() })),
  };
}
