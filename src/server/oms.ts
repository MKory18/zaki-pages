// The only module that talks to the OMS (contracts/oms-lp.v1.md).
import { config } from './config.ts';
import { get, run } from './db.ts';
import type { ChatAction, ChatOrder, OmsError, OmsGeo, OmsOrderCreated, OmsOrderInput, OmsProduct, OmsQuote, OmsOfferSwap } from '../shared/oms-types.ts';

const BASE = '/api/v1/landing';

export class OmsDown extends Error {}
export class OmsRejected extends Error {
  status: number; body: OmsError;
  constructor(status: number, body: OmsError) { super(body.error); this.status = status; this.body = body; }
}

async function call<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, timeoutMs = 7000): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${config.omsKey}`, ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${config.omsBase}${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
  } catch (e) {
    throw new OmsDown(String(e));
  }
  if (res.status >= 500 || (res.status >= 300 && res.status < 400)) throw new OmsDown(`status ${res.status}`);
  const json = await res.json().catch(() => null) as (T & { error?: unknown }) | null;
  if (json === null) throw new OmsDown('bad json');
  if (res.ok) return json as T;
  // An Arabic sentence is a refusal the visitor reads. The machine envelope
  // ({ error: { code } }) is a fault between the two systems: a bad key or a
  // busy idempotency slot must keep the customer's order in the queue.
  if (typeof json.error === 'string') throw new OmsRejected(res.status, json as unknown as OmsError);
  if (res.status === 404) throw new OmsRejected(404, { error: 'Not found' });
  throw new OmsDown(`status ${res.status}: ${(json.error as { code?: string } | undefined)?.code ?? 'unknown'}`);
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
  quote: (q: { productId: string; offerId: string; city: string }) => call<OmsQuote>('GET', `/quote?${new URLSearchParams(q)}`),
  createOrder: (input: OmsOrderInput, idem: string) => call<OmsOrderCreated>('POST', '/orders', input, { 'idempotency-key': idem }, 9000),
  addToOrder: (orderNumber: string, body: { token: string; offerId: string }) =>
    call<OmsOfferSwap>('POST', `/orders/${encodeURIComponent(orderNumber)}/post-order-offer`, body, { 'idempotency-key': `upsell:${orderNumber}:${body.offerId}` }),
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
  invalidate(productId?: string) {
    if (productId) mem.delete(`p:${productId}`);
    else for (const k of mem.keys()) if (k.startsWith('p:')) mem.delete(k);
  },
};
