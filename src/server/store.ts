// Store product pages: «اطلب الآن» opens the assistant, which takes the order in the chat (intake mode)
// and places it through the same pipeline as the landing form: same checks, OMS pricing, pixels, Telegram.
import { audit, bumpDims, get, run, uid, type Row } from './db.ts';
import { fbcOf } from './capi-outcome.ts';
import { omsFor, showsHidden } from './oms.ts';
import { storeOfPage } from './stores.ts';
import { placeOrder, type PlaceResult } from './services.ts';
import { cartBecameOrder } from './carts.ts';
import { notifyOrder } from './telegram.ts';
import { countryOf, parseUa } from './visitor.ts';
import { sha256 } from './secrets.ts';
import { isValidPhone, phoneError, phoneForMatching } from '../shared/phone-rules.ts';
import type { ChatOrder, OmsProduct } from '../shared/oms-types.ts';
import { omsAttribution } from '../shared/attribution.ts';
import { comboById, piecesOf, unitsCountError, variantsOf } from '../shared/variants.ts';

export interface Visit { ip: string; ua: string; attribution: Record<string, string> }

const settingsOf = (ws: string): Record<string, any> => { try { return JSON.parse(get('SELECT settings FROM workspaces WHERE id=?', ws)?.settings ?? '{}'); } catch { return {}; } };
const deviceClass = (ua: string) => (/ipad|tablet/i.test(ua) ? 'tablet' : /mobi|android|iphone/i.test(ua) ? 'mobile' : 'desktop');

/** The order before it exists: the product and the offer the visitor looked at, nothing about them yet. */
export function draftOrder(p: OmsProduct, offerId: string): ChatOrder {
  const offer = p.offers.find((o) => o.id === offerId) ?? p.offers.find((o) => o.isDefault) ?? p.offers[0];
  return {
    orderNumber: '', createdAt: new Date().toISOString(), confirmationStatus: 'DRAFT', editable: true,
    storeName: p.storeName, currency: p.currency, minorUnit: p.minorUnit, paymentMethod: 'COD',
    customer: { name: '', phone: '', city: '', address: '', notes: '' },
    items: [{ productId: p.id, name: p.name, offerId: offer?.id ?? '', offerName: offer?.name ?? '', quantity: offer?.quantity ?? 1, freeQuantity: offer?.freeQuantity ?? 0, price: offer?.price ?? p.basePrice, units: [] }],
    offers: p.offers.map((o) => ({ id: o.id, name: o.name, quantity: o.quantity, freeQuantity: o.freeQuantity, price: o.price })),
    variants: variantsOf(p),
    total: offer?.price ?? p.basePrice, cod: offer?.price ?? p.basePrice, deliveryFee: 0, deliveryIncluded: !!offer?.deliveryIncluded, feeKnown: false, feeExact: true,
  };
}

export interface IntakeFields { full_name: string; phone: string; city: string; address: string; offer_id: string; notes?: string;
  /** One variant id per piece of the offer (paid first), when the product has sizes or colours. */
  units?: string[] }

/** One order from a chat, placed once (the session id is its idempotency key), exactly as the landing form would place it. */
export async function placeChatOrder(s: Row, f: IntakeFields): Promise<PlaceResult | { kind: 'refused'; error: string }> {
  const page = get('SELECT * FROM pages WHERE id=?', s.page_id);
  if (!page?.product_id) return { kind: 'refused', error: 'This page is not linked to a product.' };
  const product = await omsFor(storeOfPage(page)).product(page.product_id, showsHidden(page));
  if (!product || product.status !== 'ACTIVE' || !product.storeActive) return { kind: 'refused', error: 'The product cannot be ordered right now. Offer transfer_to_human.' };
  if (!product.offers.some((o) => o.id === f.offer_id)) return { kind: 'refused', error: 'Unknown offer id: use one of the offers from get_product_information.' };
  if (!isValidPhone(f.phone, product.country)) return { kind: 'refused', error: `The phone number is not valid: ${phoneError(product.country)} Ask the customer to write it again.` };
  // Sizes and colours: a choice for every piece, as the landing form requires (§4).
  const vr = variantsOf(product);
  const count = piecesOf(product.offers.find((o) => o.id === f.offer_id));
  if (vr && unitsCountError(vr, f.units, count)) return { kind: 'refused', error: `Not placed: this product needs a choice (${vr.options.map((o) => o.name).join(' + ')}) for each of the ${count} piece(s) of this offer, paid pieces first then free ones. Ask the customer, then pass "units" with one variant id per piece from get_product_information.` };
  const visit: Visit = (() => { try { return JSON.parse(s.attr ?? '{}'); } catch { return { ip: 'local', ua: '', attribution: {} }; } })();
  // Cleaned again: a session opened before the contract holds the older shape.
  const a = omsAttribution(visit.attribution ?? {});
  const settings = settingsOf(page.workspace_id);
  const matchPhone = phoneForMatching(f.phone, product.country);
  const idem = `chat:${s.id}`;
  const result = await placeOrder({
    page, variant: 'a', idem, country: product.country,
    test: ((settings.testPhones ?? []) as string[]).includes(matchPhone.slice(-9)),
    dedupe: sha256(`${page.workspace_id}:${page.product_id}:${matchPhone}`), dedupeWindowMs: (typeof settings.duplicateHours === 'number' ? settings.duplicateHours : 24) * 3600_000,
    input: {
      productId: page.product_id, offerId: f.offer_id, landingPageId: page.id, full_name: f.full_name, phone: f.phone,
      address: f.address, city: f.city, notes: [f.notes, s.details ? `تفاصيل: ${s.details}` : ''].filter(Boolean).join(' — ') || undefined,
      campaign: a.c, deviceClass: deviceClass(visit.ua ?? ''), attribution: a,
      ...(vr && f.units ? { units: f.units.map((variantId) => ({ variantId })) } : {}),
    },
    match: { phone: f.phone, city: f.city, country: product.country, ip: visit.ip ?? 'local', ua: visit.ua ?? '', name: f.full_name, fbp: a.fbp, fbc: fbcOf(a), ttclid: a.ttclid, ttp: a.ttp, sccid: a.sccid, scid: a.scid, ga: a.ga },
    source: a.utm_source ?? '',
  });
  if (result.kind === 'sent' || result.kind === 'queued') {
    const v = parseUa(visit.ua ?? '');
    const dims = { country: countryOf(visit.ip ?? 'local'), device: v.device, os: v.os, app: v.app };
    // Counted and announced once, whatever retries happen.
    if (run('UPDATE orders SET visitor=? WHERE idem=? AND visitor IS NULL', JSON.stringify(dims), idem).changes > 0) {
      const offer = product.offers.find((o) => o.id === f.offer_id);
      const total = result.kind === 'sent' ? Number(result.receipt.total) : offer?.price;
      bumpDims(page.id, dims, 'orders', result.kind === 'sent' ? Number(result.receipt.total) || 0 : 0);
      notifyOrder(page.workspace_id, storeOfPage(page), {
        orderNumber: result.kind === 'sent' ? result.receipt.orderNumber : undefined, queued: result.kind === 'queued',
        product: product.name, offer: vr && f.units && offer ? `${offer.name} (${f.units.map((id) => comboById(vr, id)?.label ?? '؟').join('، ')})` : offer?.name, quantity: offer ? offer.quantity + (offer.freeQuantity ?? 0) : undefined, at: Date.now(), total, currency: product.currency,
        name: f.full_name, phone: f.phone, city: f.city, address: f.address, notes: f.notes || undefined, page: `${page.name} (محادثة)`,
        source: a.utm_source, campaign: a.utm_campaign ?? a.c, country: dims.country, device: dims.device, app: dims.app,
      });
      audit(page.workspace_id, 'المساعد الذكي', 'chat.order', result.kind === 'sent' ? result.receipt.orderNumber : idem);
    }
  }
  // It became an order, so nobody should chase it as abandoned — exactly as the landing form does (public.ts). 21/11 (owner):
  // a visitor who typed a name and phone in the form and then ordered with the assistant kept an open cart, which reached
  // the OMS's «السلات المهجورة» beside his own order. The chat has no form session key, so the cart is matched by phone.
  if (result.kind === 'sent' || result.kind === 'queued' || result.kind === 'held') {
    cartBecameOrder(page.id, idem, sha256(matchPhone), result.kind === 'sent' ? result.receipt.orderNumber : null);
  }
  return result;
}

