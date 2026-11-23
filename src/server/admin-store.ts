// «طلبات المتجر»: product pages for ad traffic, where the assistant takes the order in the chat.
import type { Context, Next } from 'hono';
import { adminApp, hereStore, uniqueSlug, wrongCountry } from './admin.ts';
import { all, audit, get, run, uid } from './db.ts';
import { config } from './config.ts';
import { omsFor, OmsDown, OmsRejected, productBelongs } from './oms.ts';
import { storeCountry } from './stores.ts';
import { publishPage } from './services.ts';
import { buildContent } from '../shared/structures.ts';
import { DESIGNS } from '../shared/designs.ts';
import { newSection, type PageContent } from '../shared/sections.ts';
import { suggestSlug } from '../shared/slug.ts';
import { productInfoSchema } from '../shared/product-info.ts';

const RANK: Record<string, number> = { viewer: 0, editor: 1, publisher: 2, owner: 3 };
const atLeast = (role: string) => async (c: Context<any>, next: Next) => (RANK[c.get('user').role] >= RANK[role] ? next() : c.json({ error: 'ليس لديك صلاحية لهذا الإجراء' }, 403));
const ws = (c: Context<any>): string => c.get('user').workspace_id;

/** A product page from the product itself: its photos, offers, description, features and FAQ; ordering in the chat. */
function storeContent(product: { name: string; images: string[]; description: string }, info: ReturnType<typeof productInfoSchema.parse> | null): PageContent {
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  const lines = (info?.features ?? '').split('\n').map((l) => l.replace(/^[-•*]\s*/, '').trim()).filter(Boolean).slice(0, 8);
  const extra = [
    product.images.length > 1 ? newSection('gallery', { title: 'صور المنتج', images: product.images.slice(0, 8) }) : null,
    (info?.description || product.description) ? newSection('text', { title: 'عن المنتج', body: (info?.description || product.description).slice(0, 4000) }) : null,
  ].filter(Boolean) as PageContent['sections'];
  const sections = c.sections.map((s) => {
    if (s.type === 'form') return { ...s, aiChat: true, title: 'اطلب بسهولة عبر المحادثة' };
    if (s.type === 'benefits' && lines.length) return { ...s, title: 'ليش رح يعجبك', items: lines.map((l) => { const [title, ...rest] = l.split(':'); return { title: title.trim().slice(0, 80), text: rest.join(':').trim().slice(0, 200) }; }) };
    if (s.type === 'faq' && info?.faq.length) return { ...s, items: info.faq.slice(0, 12) };
    return s;
  }) as PageContent['sections'];
  // Photos and the story right after the offers, before the ordering card.
  const at = Math.max(0, sections.findIndex((s) => s.type === 'benefits'));
  sections.splice(at, 0, ...extra);
  return { ...c, sections };
}

adminApp.get('/store', (c) => {
  const cc = hereStore(c);
  const pages = all(`SELECT id, name, slug, status, product_id, live, draft, updated_at FROM pages WHERE workspace_id=? AND store_id=? AND kind='store' ORDER BY updated_at DESC`, ws(c), cc);
  const since = Date.now() - 30 * 864e5;
  const stat = (pageId: string) => {
    const v = get(`SELECT COALESCE(SUM(views),0) v FROM stats_daily WHERE page_id=? AND day>=date('now','-29 day')`, pageId)!.v as number;
    // Every chat on a store page started with «اطلب الآن»: chats opened, orders placed in them, and confirmed.
    const s = get(`SELECT COUNT(*) chats, SUM(order_id<>'') orders, SUM(state='CONFIRMED') confirmed FROM chat_sessions WHERE page_id=? AND sandbox=0 AND created_at>?`, pageId, since);
    return { views: Number(v), chats: Number(s?.chats ?? 0), orders: Number(s?.orders ?? 0), confirmed: Number(s?.confirmed ?? 0) };
  };
  const orders = all(`SELECT s.id, s.order_number, s.state, s.order_json, s.details, s.blocked_at, s.created_at, p.name page_name FROM chat_sessions s JOIN pages p ON p.id=s.page_id
    WHERE s.workspace_id=? AND p.store_id=? AND p.kind='store' AND s.sandbox=0 AND s.order_id<>'' ORDER BY s.created_at DESC LIMIT 200`, ws(c), cc);
  const open = get(`SELECT COUNT(*) n FROM chat_sessions s JOIN pages p ON p.id=s.page_id WHERE s.workspace_id=? AND p.store_id=? AND p.kind='store' AND s.sandbox=0 AND s.mode='intake' AND s.created_at>?`, ws(c), cc, since)!.n;
  return c.json({
    base: config.publicBase, openChats: Number(open),
    pages: pages.map((p) => {
      let image = ''; try { const hero = (JSON.parse(p.live ?? p.draft).sections ?? []).find((s: any) => s.type === 'hero'); image = hero?.image ?? ''; } catch { /* */ }
      return { id: p.id, name: p.name, slug: p.slug, status: p.status, productId: p.product_id, image, url: `${config.publicBase}/lp/${p.slug}`, ...stat(p.id) };
    }),
    orders: orders.map((o) => { const j = JSON.parse(o.order_json); return { chatId: o.id, orderNumber: o.order_number, state: o.state, page: o.page_name, customer: j.customer?.name ?? '', city: j.customer?.city ?? '', cod: j.cod, currency: j.currency, details: o.details ?? '', blocked: !!o.blocked_at, at: o.created_at }; }),
  });
});

/** A new store page for one product, published right away so its link can go in an ad. */
adminApp.post('/store', atLeast('publisher'), async (c) => {
  const b = await c.req.json().catch(() => ({})) as { productId?: unknown };
  if (typeof b.productId !== 'string' || !b.productId) return c.json({ error: 'اختار منتج' }, 400);
  const cc = hereStore(c);
  let product;
  try { product = await omsFor(cc).product(b.productId); } catch (e) { return e instanceof OmsDown ? c.json({ error: 'تعذر الوصول إلى نظام الطلبات الآن' }, 503) : e instanceof OmsRejected ? c.json(e.body, e.status as 400) : Promise.reject(e); }
  if (!product) return c.json({ error: 'المنتج غير موجود بنظام الطلبات' }, 404);
  if (!productBelongs(product, storeCountry(cc))) return c.json({ error: wrongCountry(product.country, storeCountry(cc)) }, 400);
  const infoRow = get('SELECT info FROM product_info WHERE workspace_id=? AND product_id=?', ws(c), product.id);
  let info = null; try { info = infoRow ? productInfoSchema.parse(JSON.parse(infoRow.info)) : null; } catch { /* the page is built without it */ }
  const content = storeContent(product, info);
  const u = c.get('user'), id = uid(), now = Date.now();
  const slug = uniqueSlug(`p-${suggestSlug(product.sku || product.name)}`.slice(0, 50));
  run(`INSERT INTO pages(id,workspace_id,slug,name,product_id,draft,kind,created_at,updated_at,country,store_id) VALUES(?,?,?,?,?,?,'store',?,?,?,?)`, id, u.workspace_id, slug, product.name, product.id, JSON.stringify(content), now, now, storeCountry(cc), cc);
  audit(u.workspace_id, u.email, 'store.create', id, { productId: product.id });
  publishPage(get('SELECT * FROM pages WHERE id=?', id)!, u.email);
  return c.json({ id, slug, url: `${config.publicBase}/lp/${slug}` });
});
