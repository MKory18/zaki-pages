// GET /api/v1/catalog (contracts/catalog.v1.json): what the stores sell right now, as a seller on the phone would tell a
// caller. For «رَدّ» (RADD), whose call agent answers about products, prices and offers from it.
// Each product that sells (ACTIVE, its store on): its name, its price, its offers as the OMS prices them (pieces, price,
// the price before a discount, delivery included, when the offer ends), its sizes and colours, whether it is in stock, and
// the store owner's own facts from «المنتجات» (written to be told to customers). NEVER a customer, never a hidden offer
// (the OMS is asked without `include_hidden`, and an offer it marks hidden is dropped all the same), never a post-order one.
import { get } from './db.ts';
import { omsFor } from './oms.ts';
import { allStores } from './stores.ts';
import { cleanInfo } from '../shared/product-info.ts';
import { piecesOf } from '../shared/variants.ts';
import type { OmsProduct } from '../shared/oms-types.ts';

export const CATALOG_PER_MINUTE = 30;
/** One store's product list is asked of the OMS at most once a minute; a store the OMS cannot answer for keeps its last list. */
const TTL = 60_000;
const lists = new Map<string, { at: number; products: OmsProduct[] }>();

export interface CatalogOffer { name: string; pieces: number; price: number; list_price: number | null; delivery_included: boolean; ends_at: string | null; default: boolean }
export interface CatalogProduct {
  id: string; store: string; name: string; description: string; currency: string; price: number;
  in_stock: boolean | null; offers: CatalogOffer[]; options: { name: string; values: string[] }[]; info: Record<string, unknown> | null;
}
export interface Catalog { generated_at: string; stores: { id: string; name: string; country: string }[]; products: CatalogProduct[]; partial: boolean }

async function listOf(store: string): Promise<OmsProduct[] | null> {
  const hit = lists.get(store);
  if (hit && Date.now() - hit.at < TTL) return hit.products;
  try {
    const products = await omsFor(store).listProducts();
    lists.set(store, { at: Date.now(), products });
    return products;
  } catch {
    return hit?.products ?? null;
  }
}

const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

function infoOf(workspaceId: string, productId: string): Record<string, unknown> | null {
  const r = get('SELECT info FROM product_info WHERE workspace_id=? AND product_id=?', workspaceId, productId);
  try { return cleanInfo(r ? JSON.parse(r.info) : null); } catch { return null; }
}

function view(p: OmsProduct, store: string, workspaceId: string): CatalogProduct {
  const now = Date.now();
  const offers = (p.offers ?? [])
    .filter((o) => o.hidden !== true && !(o.endsAt && Date.parse(o.endsAt) <= now))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((o) => ({
      name: clip(o.name, 120), pieces: piecesOf(o), price: o.price,
      list_price: typeof o.listPrice === 'number' && o.listPrice > o.price ? o.listPrice : null,
      delivery_included: !!o.deliveryIncluded, ends_at: o.endsAt ?? null, default: !!o.isDefault,
    }));
  return {
    id: p.id, store, name: clip(p.name, 200), description: clip(p.description, 800), currency: p.currency, price: p.basePrice,
    in_stock: typeof p.availableStock === 'number' ? p.availableStock > 0 : null,
    offers,
    options: (p.variants?.options ?? []).map((o) => ({ name: clip(o.name, 60), values: o.values.map((v) => clip(v.label, 60)).filter(Boolean) })),
    info: infoOf(workspaceId, p.id),
  };
}

/** Every store's products that sell now. A store the OMS cannot answer for (and never did) is left out: `partial`. */
export async function catalog(workspaceId: string): Promise<Catalog> {
  const stores = allStores();
  let partial = false;
  const products: CatalogProduct[] = [];
  const seen = new Set<string>();
  const got = await Promise.all(stores.map((s) => listOf(s.id)));
  stores.forEach((s, i) => {
    const list = got[i];
    if (!list) { partial = true; return; }
    for (const p of list) {
      // An every-country key can list one product under two stores: it is told once, under the first.
      if (seen.has(p.id) || p.status !== 'ACTIVE' || p.storeActive === false) continue;
      seen.add(p.id);
      products.push(view(p, s.id, workspaceId));
    }
  });
  return { generated_at: new Date().toISOString(), stores: stores.map((s) => ({ id: s.id, name: s.name, country: s.country })), products, partial };
}
