// The products screen: every product in the order system, and what the assistant should know about each.
import type { Context, Next } from 'hono';
import { adminApp, hereStore } from './admin.ts';
import { all, audit, get, run } from './db.ts';
import { omsFor, OmsDown, OmsRejected } from './oms.ts';
import { infoFromSections, mergeInfo, productInfoSchema, INFO_KEYS, type ProductInfo } from '../shared/product-info.ts';

const RANK: Record<string, number> = { viewer: 0, editor: 1, publisher: 2, owner: 3 };
const atLeast = (role: string) => async (c: Context<any>, next: Next) => (RANK[c.get('user').role] >= RANK[role] ? next() : c.json({ error: 'ليس لديك صلاحية لهذا الإجراء' }, 403));
const ws = (c: Context<any>): string => c.get('user').workspace_id;

export function infoRow(workspaceId: string, productId: string): ProductInfo | null {
  const r = get('SELECT info FROM product_info WHERE workspace_id=? AND product_id=?', workspaceId, productId);
  try { return r ? productInfoSchema.parse(JSON.parse(r.info)) : null; } catch { return null; }
}
const filledOf = (i: ProductInfo | null) => (i ? INFO_KEYS.filter((k) => i[k].trim()).length + (i.faq.length ? 1 : 0) : 0);

function omsFail(c: Context, e: unknown) {
  if (e instanceof OmsRejected) return c.json(e.body, e.status as 400);
  if (e instanceof OmsDown) return c.json({ error: 'تعذر الوصول إلى نظام الطلبات الآن' }, 503);
  throw e;
}

adminApp.get('/product-info', async (c) => {
  let products;
  try { products = await omsFor(hereStore(c)).listProducts(); } catch (e) { return omsFail(c, e); }
  const infos = new Map(all('SELECT product_id, info, updated_at FROM product_info WHERE workspace_id=?', ws(c)).map((r) => [r.product_id, r]));
  const pages = new Map(all(`SELECT product_id, COUNT(*) n, SUM(status='published') live FROM pages WHERE workspace_id=? AND store_id=? AND product_id IS NOT NULL GROUP BY product_id`, ws(c), hereStore(c)).map((r) => [r.product_id, r]));
  return c.json({
    total: INFO_KEYS.length + 1,
    products: products.map((p) => {
      const row = infos.get(p.id);
      let info: ProductInfo | null = null; try { info = row ? productInfoSchema.parse(JSON.parse(row.info)) : null; } catch { /* unreadable: treated as empty */ }
      const pg = pages.get(p.id);
      return {
        id: p.id, name: p.name, image: p.images[0] ?? '', status: p.status, storeName: p.storeName, country: p.country,
        price: p.offers.find((o) => o.isDefault)?.price ?? p.basePrice, currency: p.currency,
        pages: Number(pg?.n ?? 0), livePages: Number(pg?.live ?? 0), filled: filledOf(info), updatedAt: row?.updated_at ?? null,
      };
    }),
  });
});

adminApp.get('/product-info/:id', async (c) => {
  const id = c.req.param('id');
  let product;
  try { product = await omsFor(hereStore(c)).product(id); } catch (e) { return omsFail(c, e); }
  if (!product) return c.json({ error: 'المنتج غير موجود بنظام الطلبات' }, 404);
  const pages = all('SELECT id, name, slug, status FROM pages WHERE workspace_id=? AND product_id=? ORDER BY updated_at DESC', ws(c), id);
  // The library pictures linked to this product, for the assistant to send: how many of each kind, and a few to show.
  const photos = all(`SELECT id, url, kind FROM media WHERE workspace_id=? AND product_id=? AND kind IN ('product','review') ORDER BY created_at DESC`, ws(c), id);
  const images = { product: photos.filter((m) => m.kind === 'product').length, review: photos.filter((m) => m.kind === 'review').length, recent: photos.slice(0, 8).map((m) => ({ id: m.id, url: m.url, kind: m.kind })) };
  return c.json({ product, info: infoRow(ws(c), id) ?? productInfoSchema.parse({}), pages, images });
});

adminApp.put('/product-info/:id', atLeast('publisher'), async (c) => {
  const parsed = productInfoSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0].message }, 400);
  const info = { ...parsed.data, faq: parsed.data.faq.filter((f) => f.q.trim() && f.a.trim()) };
  const u = c.get('user');
  run(`INSERT INTO product_info(workspace_id,product_id,info,updated_by,updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(workspace_id,product_id) DO UPDATE SET info=excluded.info, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
    ws(c), c.req.param('id'), JSON.stringify(info), u.email, Date.now());
  audit(ws(c), u.email, 'product.info', c.req.param('id'));
  return c.json({ info });
});

/** A starting point from what is already written: the order system's description and this product's landing pages. */
adminApp.get('/product-info/:id/suggest', async (c) => {
  const id = c.req.param('id');
  const product = await omsFor(hereStore(c)).product(id).catch(() => null);
  const parts = all('SELECT live, draft FROM pages WHERE workspace_id=? AND product_id=? ORDER BY status=\'published\' DESC, updated_at DESC', ws(c), id).map((p) => {
    try { return infoFromSections(JSON.parse(p.live ?? p.draft).sections ?? []); } catch { return {}; }
  });
  return c.json({ info: mergeInfo({ description: product?.description ?? '' }, ...parts) });
});
