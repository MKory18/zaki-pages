// The only module that talks to the OMS (contracts/oms-lp.v1.md).
// Every call is for ONE store and carries that store's token (oms-token.ts): `omsFor(store)` is the only way in, so a
// page, order, cart or chat of one store can never be sent with another store's key. A country's main store has the
// country's code as its id (stores.ts), so `omsFor(country)` still names that country's main store, as it always did.
import { createHash } from 'node:crypto';
import { config } from './config.ts';
import { get, run } from './db.ts';
import { dropRetired, scrubToken, tokenFor } from './oms-token.ts';
import { countries, legacyCountry } from './countries.ts';
import { storeCountry, storeOrDefault } from './stores.ts';
import type { OmsStore } from '../shared/oms-types.ts';
import type { ChatAction, ChatOrder, OmsChatUpdate, OmsError, OmsGeo, OmsOrderCreated, OmsOrderInput, OmsProduct, OmsQuote, OmsOfferSwap } from '../shared/oms-types.ts';

const BASE = '/api/v1/landing';

export class OmsDown extends Error {}
export class OmsRejected extends Error {
  status: number; body: OmsError;
  constructor(status: number, body: OmsError) { super(body.error); this.status = status; this.body = body; }
}

/** Who a call is for: the store whose token it carries, and (`pin`) the key an order or thread was first sent with. */
export interface OmsKey { store: string; pin?: string | null }

async function call<T>(key: OmsKey, method: string, path: string, body?: unknown, extra: Record<string, string> = {}, timeoutMs = 7000, token?: string): Promise<T> {
  const t = token !== undefined ? { token, retired: false } : tokenFor(key.store, key.pin);
  const headers: Record<string, string> = { authorization: `Bearer ${t.token}`, ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${config.omsBase}${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
  } catch (e) {
    throw new OmsDown(String(e));
  }
  // A retired key the OMS no longer accepts is dropped: the next try goes with the country's key in use.
  if (res.status === 401 && t.retired) dropRetired(t.token);
  if (res.status >= 500 || (res.status >= 300 && res.status < 400)) throw new OmsDown(`status ${res.status}`);
  const json = await res.json().catch(() => null) as (T & { error?: unknown }) | null;
  // A 404 page that is not JSON is a door this OMS does not have (an older release): named, so a caller can tell.
  if (json === null) throw new OmsDown(res.status === 404 ? 'status 404' : 'bad json');
  if (res.ok) return json as T;
  // An Arabic sentence is a refusal the visitor reads. The machine envelope
  // ({ error: { code } }) is a fault between the two systems: a bad key or a
  // busy idempotency slot must keep the customer's order in the queue.
  if (typeof json.error === 'string') throw new OmsRejected(res.status, json as unknown as OmsError);
  if (res.status === 404) throw new OmsRejected(404, { error: 'Not found' });
  throw new OmsDown(`status ${res.status}: ${(json.error as { code?: string } | undefined)?.code ?? 'unknown'}`);
}

/**
 * «اختبر الربط»: one call to the OMS health door (it checks the token and its products.read scope) with this token.
 * The answer is told by its status alone, never by its body, and never carries the token.
 */
export async function pingOms(token: string): Promise<{ ok: true; ms: number } | { ok: false; error: string }> {
  const t = Date.now();
  let res: Response;
  try {
    res = await fetch(`${config.omsBase}${BASE}/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(6000), redirect: 'manual' });
  } catch (e) {
    return { ok: false, error: scrubToken(`ما قدرنا نوصل لنظام الطلبات (${e instanceof Error && e.name === 'TimeoutError' ? 'ما ردّ بالوقت' : 'العنوان ما ردّ'})`, token) };
  }
  await res.body?.cancel().catch(() => {});
  if (res.ok) return { ok: true, ms: Date.now() - t };
  if (res.status === 401) return { ok: false, error: 'التوكن انتهى أو انسحب: اعمل توكن جديد من نظام الطلبات «الإعدادات ← توكنات الأنظمة» والصقه هون' };
  if (res.status === 403) return { ok: false, error: 'التوكن شغّال بس ناقصه صلاحية: لازم يكون لـ«نظام صفحات الهبوط» مع قراءة المنتجات وإنشاء طلب' };
  if (res.status === 429) return { ok: false, error: 'نظام الطلبات عم يقول تجارب كتير، جرّب بعد دقيقة' };
  return { ok: false, error: `نظام الطلبات ردّ بخطأ (${res.status})` };
}

/** The countries of the products a token lists (to tell which country a pasted token belongs to). Null when it cannot list. */
export async function tokenCountries(token: string): Promise<string[] | null> {
  try {
    const r = await call<{ products: OmsProduct[] }>({ store: '' }, 'GET', '/products', undefined, {}, 20_000, token);
    return [...new Set((r.products ?? []).map((p) => String(p.country ?? '').toUpperCase()).filter(Boolean))];
  } catch { return null; }
}

/**
 * The OMS stores a token sees, each with its country and currency (`GET /stores`). Null when the OMS cannot say — an
 * older release without that door, or the OMS out of reach: the screen then falls back to typing the store's name.
 */
export async function tokenStores(token: string): Promise<OmsStore[] | null> {
  if (!token) return null;
  try {
    const r = await call<{ stores: OmsStore[] }>({ store: '' }, 'GET', '/stores', undefined, {}, 10_000, token);
    return Array.isArray(r.stores) ? r.stores.map((s) => ({ ...s, country: String(s.country ?? '').toUpperCase() })) : null;
  } catch { return null; }
}

const mem = new Map<string, { at: number; v: unknown }>();
const TTL = 60_000;

/** `legacyKey`: the key the same snapshot had before countries (read only as a last resort, for the legacy country). */
async function cached<T>(key: string, ttl: number, fetcher: () => Promise<T>, legacyKey?: string): Promise<T | null> {
  const hit = mem.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.v as T;
  try {
    const v = await fetcher();
    mem.set(key, { at: Date.now(), v });
    run('INSERT INTO oms_cache(key,json,fetched_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at', key, JSON.stringify(v), Date.now());
    return v;
  } catch (e) {
    if (e instanceof OmsRejected && e.status === 404) { mem.delete(key); run('DELETE FROM oms_cache WHERE key=?', key); return null; }
    // OMS unreachable: keep selling from the last known snapshot.
    if (hit) return hit.v as T;
    const row = get('SELECT json FROM oms_cache WHERE key=?', key) ?? (legacyKey ? get('SELECT json FROM oms_cache WHERE key=?', legacyKey) : undefined);
    return row ? JSON.parse(row.json) as T : null;
  }
}

/**
 * Does this product belong under this country here? Its own country, or a country Pages has not been given (an
 * every-country key lists those, and they stay sellable where they always were). A product of ANOTHER configured
 * country never does: that country has its own pages and its own token.
 */
export function productBelongs(p: { country?: string | null }, cc: string): boolean {
  const pc = String(p.country ?? '').toUpperCase();
  return pc === cc || !pc || !countries().includes(pc);
}

/**
 * «إظهار العرض المخفي» (pages.show_hidden_offers): this page reads its product with the OMS's hidden offers
 * (`include_hidden=1`, contract §1). Off on every page unless the owner turned it on, and off for anything that is not a page.
 */
export const showsHidden = (page: { show_hidden_offers?: unknown } | null | undefined): boolean => Number(page?.show_hidden_offers ?? 0) === 1;
/** The same switch, for a row that only knows its page's id (a chat, a cart). */
export const pageShowsHidden = (pageId: string | null | undefined): boolean => !!pageId && showsHidden(get('SELECT show_hidden_offers FROM pages WHERE id=?', pageId));
/** A product as a page without the switch sees it: never an offer the OMS marks hidden, whatever it sent. */
const dropHidden = (p: OmsProduct): OmsProduct => (p.offers?.some((o) => o.hidden === true) ? { ...p, offers: p.offers.filter((o) => o.hidden !== true) } : p);

/**
 * The OMS, as one store sees it: every call carries that store's token (and `pin`, the key a retry must reuse). The
 * store's country keeps its products to that country; a key bound to the store (on the OMS) keeps them to the store.
 */
export function omsFor(store: string, pin?: string | null) {
  const sid = storeOrDefault(store);
  const cc = storeCountry(sid);
  const key: OmsKey = { store: sid, pin };
  const legacy = sid === legacyCountry();
  return {
    country: cc,
    store: sid,
    /** This store's products. An every-country key lists all countries: only this store's country's are kept. */
    listProducts: () => call<{ products: OmsProduct[] }>(key, 'GET', '/products', undefined, {}, 20_000).then((r) => r.products.filter((p) => productBelongs(p, cc)).map(dropHidden)),
    /**
     * One product. `hidden`: the page's «إظهار العرض المخفي» (`showsHidden(page)`): asked with `include_hidden=1` and
     * kept under its own cache key (`ph:`), so a page without the switch never reads a snapshot that holds hidden offers.
     * Without it `include_hidden` is never sent, and an offer marked hidden is dropped all the same.
     */
    product: (id: string, hidden = false) => (hidden
      ? cached(`ph:${sid}:${id}`, TTL, () => call<OmsProduct>(key, 'GET', `/products/${encodeURIComponent(id)}?include_hidden=1`))
      : cached(`p:${sid}:${id}`, TTL, () => call<OmsProduct>(key, 'GET', `/products/${encodeURIComponent(id)}`), legacy ? `p:${id}` : undefined).then((p) => (p ? dropHidden(p) : p))),
    geo: (country: string) => cached(`g:${sid}:${country}`, 3600_000, () => call<OmsGeo>(key, 'GET', `/geo/${encodeURIComponent(country)}`), legacy ? `g:${country}` : undefined),
    /** §3. `units`: one variant id per piece (paid first, then free); left out, the quote is the offer's base price. */
    quote: ({ units, ...q }: { productId: string; offerId: string; city: string; units?: string[] }) =>
      call<OmsQuote>(key, 'GET', `/quote?${new URLSearchParams(units?.length ? { ...q, units: units.join(',') } : q)}`),
    createOrder: (input: OmsOrderInput, idem: string) => call<OmsOrderCreated>(key, 'POST', '/orders', input, { 'idempotency-key': idem }, 9000),
    /** §5. A different choice of pieces is a different request, so it carries its own key. */
    addToOrder: (orderNumber: string, body: { token: string; offerId: string; units?: { variantId: string }[] }) =>
      call<OmsOfferSwap>(key, 'POST', `/orders/${encodeURIComponent(orderNumber)}/post-order-offer`, body,
        { 'idempotency-key': `upsell:${orderNumber}:${body.offerId}${body.units?.length ? `:${createHash('sha256').update(body.units.map((u) => u.variantId).join(',')).digest('hex').slice(0, 16)}` : ''}` }),
    health: () => call<{ ok: boolean }>(key, 'GET', '/health', undefined, {}, 3000),
    /** §9: an abandoned cart into the OMS's own list, upserted by externalId. */
    putCart: (body: Record<string, unknown>, idem: string) => call<{ id: string; status: string }>(key, 'POST', '/abandoned-carts', body, { 'idempotency-key': idem }, 9000),
    cartRecovered: (externalId: string, orderNumber: string | null, idem: string) =>
      call<{ status: string }>(key, 'POST', `/abandoned-carts/${encodeURIComponent(externalId)}/recovered`, { orderNumber }, { 'idempotency-key': idem }, 9000),
    chatOrder: (orderNumber: string, token: string, timeoutMs = 6000) =>
      call<ChatOrder>(key, 'GET', `/orders/${encodeURIComponent(orderNumber)}?${new URLSearchParams({ token })}`, undefined, {}, timeoutMs),
    /** A decision the customer made in the chat. Idempotent per key; the OMS writes the status, never this system. */
    chatAction: (orderNumber: string, action: ChatAction, body: Record<string, unknown>, idem: string) =>
      call<{ order: ChatOrder; already?: boolean }>(key, 'POST', `/orders/${encodeURIComponent(orderNumber)}/${action}`, body, { 'idempotency-key': idem }, 9000),
    /** §11: one conversation's new lines into the OMS inbox «رسائل اللاندينج». Idempotent per line id on the OMS side. */
    chatRelay: (body: Record<string, unknown>, idem: string) =>
      call<{ threadId: string; botPaused: boolean; written: number }>(key, 'POST', '/chat/messages', body, { 'idempotency-key': idem }, 8000),
  };
}
export type Oms = ReturnType<typeof omsFor>;

/** §11: what the staff did since `after`, for the conversations this token sees (a country-bound key: its country only). */
export const chatUpdatesWith = (token: string, after: string) =>
  call<{ updates: OmsChatUpdate[]; cursor: string; more?: boolean }>({ store: '' }, 'GET', `/chat/updates?${new URLSearchParams({ after })}`, undefined, {}, 6000, token);

/** A product's snapshot changed in the OMS: forgotten under every country. */
export function invalidate(productId?: string) {
  for (const k of mem.keys()) {
    if (!k.startsWith('p:') && !k.startsWith('ph:')) continue;
    if (!productId || k.endsWith(`:${productId}`)) mem.delete(k);
  }
}
