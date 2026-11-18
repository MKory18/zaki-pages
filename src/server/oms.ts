// The only module that talks to the OMS (contracts/oms-lp.v1.md).
import { createHash } from 'node:crypto';
import { config } from './config.ts';
import { get, run } from './db.ts';
import { omsToken, scrubToken } from './oms-token.ts';
import type { ChatAction, ChatOrder, OmsChatUpdate, OmsError, OmsGeo, OmsOrderCreated, OmsOrderInput, OmsProduct, OmsQuote, OmsOfferSwap } from '../shared/oms-types.ts';

const BASE = '/api/v1/landing';

export class OmsDown extends Error {}
export class OmsRejected extends Error {
  status: number; body: OmsError;
  constructor(status: number, body: OmsError) { super(body.error); this.status = status; this.body = body; }
}

async function call<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, timeoutMs = 7000): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${omsToken().token}`, ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${config.omsBase}${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
  } catch (e) {
    throw new OmsDown(String(e));
  }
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

const mem = new Map<string, { at: number; v: unknown }>();
const TTL = 60_000;

async function cached<T>(key: string, ttl: number, fetcher: () => Promise<T>): Promise<T | null> {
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
    const row = get('SELECT json FROM oms_cache WHERE key=?', key);
    return row ? JSON.parse(row.json) as T : null;
  }
}

export const oms = {
  listProducts: () => call<{ products: OmsProduct[] }>('GET', '/products', undefined, {}, 20_000).then((r) => r.products),
  product: (id: string) => cached(`p:${id}`, TTL, () => call<OmsProduct>('GET', `/products/${encodeURIComponent(id)}`)),
  geo: (country: string) => cached(`g:${country}`, 3600_000, () => call<OmsGeo>('GET', `/geo/${encodeURIComponent(country)}`)),
  /** §3. `units`: one variant id per piece (paid first, then free); left out, the quote is the offer's base price. */
  quote: ({ units, ...q }: { productId: string; offerId: string; city: string; units?: string[] }) =>
    call<OmsQuote>('GET', `/quote?${new URLSearchParams(units?.length ? { ...q, units: units.join(',') } : q)}`),
  createOrder: (input: OmsOrderInput, idem: string) => call<OmsOrderCreated>('POST', '/orders', input, { 'idempotency-key': idem }, 9000),
  /** §5. A different choice of pieces is a different request, so it carries its own key. */
  addToOrder: (orderNumber: string, body: { token: string; offerId: string; units?: { variantId: string }[] }) =>
    call<OmsOfferSwap>('POST', `/orders/${encodeURIComponent(orderNumber)}/post-order-offer`, body,
      { 'idempotency-key': `upsell:${orderNumber}:${body.offerId}${body.units?.length ? `:${createHash('sha256').update(body.units.map((u) => u.variantId).join(',')).digest('hex').slice(0, 16)}` : ''}` }),
  health: () => call<{ ok: boolean }>('GET', '/health', undefined, {}, 3000),
  /** §9: an abandoned cart into the OMS's own list, upserted by externalId. */
  putCart: (body: Record<string, unknown>, idem: string) => call<{ id: string; status: string }>('POST', '/abandoned-carts', body, { 'idempotency-key': idem }, 9000),
  cartRecovered: (externalId: string, orderNumber: string | null, idem: string) =>
    call<{ status: string }>('POST', `/abandoned-carts/${encodeURIComponent(externalId)}/recovered`, { orderNumber }, { 'idempotency-key': idem }, 9000),
  chatOrder: (orderNumber: string, token: string, timeoutMs = 6000) =>
    call<ChatOrder>('GET', `/orders/${encodeURIComponent(orderNumber)}?${new URLSearchParams({ token })}`, undefined, {}, timeoutMs),
  /** A decision the customer made in the chat. Idempotent per key; the OMS writes the status, never this system. */
  chatAction: (orderNumber: string, action: ChatAction, body: Record<string, unknown>, idem: string) =>
    call<{ order: ChatOrder; already?: boolean }>('POST', `/orders/${encodeURIComponent(orderNumber)}/${action}`, body, { 'idempotency-key': idem }, 9000),
  /** §11: one conversation's new lines into the OMS inbox «رسائل اللاندينج». Idempotent per line id on the OMS side. */
  chatRelay: (body: Record<string, unknown>, idem: string) =>
    call<{ threadId: string; botPaused: boolean; written: number }>('POST', '/chat/messages', body, { 'idempotency-key': idem }, 8000),
  /** §11: what the staff did since `after` (replies, the bot paused or given back), for every conversation of this company. */
  chatUpdates: (after: string) =>
    call<{ updates: OmsChatUpdate[]; cursor: string; more?: boolean }>('GET', `/chat/updates?${new URLSearchParams({ after })}`, undefined, {}, 6000),
  invalidate(productId?: string) {
    if (productId) mem.delete(`p:${productId}`);
    else for (const k of mem.keys()) if (k.startsWith('p:')) mem.delete(k);
  },
};
