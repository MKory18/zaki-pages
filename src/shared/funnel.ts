// The order-form funnel as Meta custom events: fired in the browser (fbq trackSingleCustom) and sent by the
// server (Conversions API) with the SAME event id, so Meta keeps one. Shared by the island and the server. Pure.
//
// Each fires once per session per meaning; OfferSelected fires again only when the chosen offer changes.
// FormStart is the first typing in the order form: the same moment InitiateCheckout already marks, as its own
// custom event (InitiateCheckout is left exactly as it was, so nothing is counted twice under one name).

export const FUNNEL_EVENTS = ['FormStart', 'GovernorateSelected', 'OfferSelected', 'AbandonedCart'] as const;
export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];
export const isFunnelEvent = (s: unknown): s is FunnelEvent => typeof s === 'string' && (FUNNEL_EVENTS as readonly string[]).includes(s);

/** A funnel event id: `fx-` and a v4-shaped uuid. Never derived from anything about the customer. */
export const FX_ID = /^fx-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What this session already sent: meaning → the key it was sent for (the offer id for OfferSelected, '' otherwise). */
export type FunnelState = Record<string, string>;

/** Should this meaning fire now? `key` is the offer id for OfferSelected; the others ignore it. */
export function shouldFire(state: FunnelState, name: FunnelEvent, key = ''): boolean {
  if (!(name in state)) return true;
  return name === 'OfferSelected' && state[name] !== key;
}

/** The state after firing (a new object; the caller stores it). */
export const fired = (state: FunnelState, name: FunnelEvent, key = ''): FunnelState => ({ ...state, [name]: name === 'OfferSelected' ? key : '' });

/** The custom data each event may carry: no name, phone, address or free text, ever. */
export interface FunnelData { value?: number; currency?: string; offer_id?: string; offer_name?: string; qty?: number; governorate?: string }

/** Keeps only the allowed keys, each checked; anything else is dropped. Never throws. */
export function cleanFunnelData(raw: unknown): FunnelData {
  const out: FunnelData = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.value === 'number' && Number.isFinite(r.value) && r.value >= 0 && r.value < 1e9) out.value = r.value;
  if (typeof r.currency === 'string' && /^[A-Z]{3}$/.test(r.currency)) out.currency = r.currency;
  if (typeof r.offer_id === 'string' && /^[\w-]{1,64}$/.test(r.offer_id)) out.offer_id = r.offer_id;
  if (typeof r.offer_name === 'string' && r.offer_name.trim() && r.offer_name.length <= 80) out.offer_name = r.offer_name.trim();
  if (typeof r.qty === 'number' && Number.isInteger(r.qty) && r.qty > 0 && r.qty < 1000) out.qty = r.qty;
  if (typeof r.governorate === 'string' && r.governorate.trim() && r.governorate.length <= 60) out.governorate = r.governorate.trim();
  return out;
}

/** A fresh funnel event id (crypto randomness, v4 layout), matching FX_ID. */
export function newFunnelId(): string {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `fx-${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
