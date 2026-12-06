import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { all, audit, get, rateLimit, run, tx, uid, type Row } from './db.ts';
import { config } from './config.ts';
import { domainToken, encrypt, hashPassword, secretHint, decrypt, sha256, signPreview, verifyPassword } from './secrets.ts';
import type { OmsStore } from '../shared/oms-types.ts';
import { invalidate, omsFor, OmsDown, OmsRejected, pingOms, productBelongs, showsHidden, tokenCountries, tokenStores, type Oms } from './oms.ts';
import { clearOmsToken, omsToken, omsTokenProblem, omsTokenView, saveOmsToken } from './oms-token.ts';
import { activeCountry, addCountry, countries, countryName, isCountry, orDefault, removeCountry, removeCountryProblem } from './countries.ts';
import { activeStore, addStore, allStores, isStore, linkOmsStore, removeStore, removeStoreProblem, renameStore, storeById, storeCountry, storeNameProblem, storeOfPage, storesOf } from './stores.ts';
import { COUNTRIES, SCOPES, scopeOf } from '../shared/pixel-scope.ts';
import { pixelStatus, verifyMetaToken } from './capi.ts';
import { retryCartsNow } from './carts.ts';
import { pageCache, parseStored, publishPage, purgePage, releaseHeld, verifyDomain } from './services.ts';
import { compressible, compressNow, heroFirst, keepOriginal, mainVariant, ready, storeMedia, toWebp } from './images.ts';
import { buildPublicHtml, finishPublic } from './public.ts';
import { subsetFontsMap } from './fonts-subset.ts';
import { localizeImages } from './images.ts';
import { fontByKey, fontFiles } from '../shared/fonts.ts';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { renderFragment, renderPage } from './render/page.ts';
import { brandOf, catalogFor, clientIp, manifest } from './public.ts';
import { contentRefusal, contentSchema, starterSections, themeSchema, type PageContent } from '../shared/sections.ts';
import { buildContent, INITIAL_DEFAULT_TEMPLATE, STRUCTURES, validTemplate, type TemplateChoice } from '../shared/structures.ts';
import { DESIGNS, designById } from '../shared/designs.ts';
import { normalizeHost, slugProblem, suggestSlug } from '../shared/slug.ts';
import { aiKey, aiKeyProblem, clearAiKey, envAiKeySet, saveAiKey } from './ai-key.ts';
import { pingModel } from './chat-llm.ts';
import { CAPTION_MAX, isKind, MEDIA_KINDS } from '../shared/chat-images.ts';

type Env = { Variables: { user: Row } };
export const adminApp = new Hono<Env>();

const leadQuietMs = () => Number(process.env.ZP_LEAD_QUIET_MS ?? 15 * 60_000);
const COOKIE = 'zp_session';
const SESSION_MS = 14 * 864e5;
// An editor changes drafts, a publisher decides what visitors see, the owner holds settings and code.
const ROLE_RANK: Record<string, number> = { viewer: 1, editor: 2, publisher: 3, owner: 4 };

adminApp.onError((err, c) => {
  console.error('[admin]', err);
  return c.json({ error: 'حدث خطأ داخلي' }, 500);
});

adminApp.post('/login', async (c) => {
  const rl = rateLimit(`login:${clientIp(c)}`, 10, 600_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return c.json({ error: 'محاولات كثيرة، انتظر قليلًا' }, 429); }
  const b = await c.req.json().catch(() => ({})) as { email?: string; password?: string };
  const u = get('SELECT * FROM users WHERE email=?', (b.email ?? '').trim().toLowerCase());
  if (!u || !verifyPassword(b.password ?? '', u.pass)) return c.json({ error: 'البريد أو كلمة المرور غير صحيحة' }, 401);
  const token = randomBytes(32).toString('hex');
  run('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)', sha256(token), u.id, Date.now() + SESSION_MS);
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: config.production, path: '/', maxAge: SESSION_MS / 1000 });
  run('UPDATE users SET last_seen_at=? WHERE id=?', Date.now(), u.id);
  return c.json(meOf(u));
});

const requireAuth: MiddlewareHandler<Env> = async (c, next) => {
  const token = getCookie(c, COOKIE);
  const u = token ? get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?', sha256(token), Date.now()) : undefined;
  if (!u) return c.json({ error: 'سجّل الدخول أولاً' }, 401);
  if (c.req.method !== 'GET') {
    const origin = c.req.header('origin');
    if (origin) {
      const allowed = new URL(origin).host === c.req.header('host') || (!config.production && origin.includes('localhost'));
      if (!allowed) return c.json({ error: 'طلب غير موثوق المصدر' }, 403);
    }
  }
  // "Last seen" for the team list, written at most every five minutes.
  if (!u.last_seen_at || Date.now() - u.last_seen_at > 300_000) run('UPDATE users SET last_seen_at=? WHERE id=?', Date.now(), u.id);
  c.set('user', u);
  await next();
};
export const need = (role: 'editor' | 'publisher' | 'owner'): MiddlewareHandler<Env> => async (c, next) => {
  if (ROLE_RANK[c.get('user').role] < ROLE_RANK[role]) return c.json({ error: 'ليس لديك صلاحية لهذا الإجراء' }, 403);
  await next();
};
adminApp.use('*', async (c, next) => (c.req.path.endsWith('/login') ? next() : requireAuth(c, next)));

adminApp.post('/logout', (c) => {
  const token = getCookie(c, COOKIE);
  if (token) run('DELETE FROM sessions WHERE token_hash=?', sha256(token));
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});
function meOf(u: Row) {
  let prefs = {}; try { prefs = JSON.parse(u.prefs || '{}'); } catch { /* defaults */ }
  // The country this person works in (the switcher at the top), and the countries there are — and the store of that
  // country they work in, with the country's stores (one store: the switcher shows none).
  const country = activeCountry(u);
  return {
    id: u.id, email: u.email, name: u.name || '', role: u.role, prefs, country, countries: countries().map((code) => ({ code, name: countryName(code) })),
    store: activeStore(u, country), stores: storesOf(country).map(({ id, name, main }) => ({ id, name, main })),
  };
}
/** The country the person making this request works in. */
export const here = (c: Context<Env>): string => activeCountry(c.get('user'));
/** The store (of that country) the person making this request works in: its pages, token, pixels, assistant and numbers. */
export const hereStore = (c: Context<Env>): string => activeStore(c.get('user'), here(c));
adminApp.get('/me', (c) => c.json(meOf(c.get('user'))));
/** The switcher: every list after this is this country's. Kept per person, so the next visit opens on it. */
adminApp.put('/me/country', async (c) => {
  const b = await c.req.json().catch(() => ({})) as { country?: unknown };
  if (!isCountry(b.country)) return c.json({ error: 'البلد غير موجود' }, 400);
  run(`UPDATE users SET country=?, store='' WHERE id=?`, b.country, c.get('user').id);
  return c.json(meOf(get('SELECT * FROM users WHERE id=?', c.get('user').id)!));
});
/** The store switcher (beside the country): every list after this is this store's. Kept per person too. */
adminApp.put('/me/store', async (c) => {
  const b = await c.req.json().catch(() => ({})) as { store?: unknown };
  const s = storeById(b.store);
  if (!s) return c.json({ error: 'المتجر غير موجود' }, 400);
  run('UPDATE users SET country=?, store=? WHERE id=?', s.country, s.id, c.get('user').id);
  return c.json(meOf(get('SELECT * FROM users WHERE id=?', c.get('user').id)!));
});

function omsFail(c: Context, e: unknown) {
  if (e instanceof OmsRejected) return c.json(e.body, e.status as 400);
  if (e instanceof OmsDown) return c.json({ error: 'تعذر الوصول إلى نظام الطلبات الآن' }, 503);
  throw e;
}

adminApp.get('/products', async (c) => {
  try {
    const products = await omsFor(hereStore(c)).listProducts();
    // Each product's picture is copied into /m/ now, so a page (its sticky card, its search-engine picture) never hot-links the OMS.
    for (const p of products) { const src = p.images?.[0]; if (src && compressible(src)) ready(src); }
    return c.json({ products });
  } catch (e) { return omsFail(c, e); }
});

adminApp.get('/status', async (c) => {
  const cc = hereStore(c);
  let omsOk = false; try { omsOk = (await omsFor(cc).health()).ok; } catch { /* shown as down */ }
  const ws = c.get('user').workspace_id;
  const q = (s: string) => get(`SELECT COUNT(*) n FROM orders o JOIN pages p ON p.id=o.page_id WHERE o.workspace_id=? AND p.store_id=? AND o.status='${s}'`, ws, cc)!.n as number;
  return c.json({ oms: omsOk, queued: q('queued'), dead: q('dead'), failedConversions: get(`SELECT COUNT(*) n FROM conversions WHERE status='failed'`)!.n });
});

const pageOf = (c: Context<Env>): Row | undefined => get('SELECT * FROM pages WHERE id=? AND workspace_id=?', c.req.param('id'), c.get('user').workspace_id);

function summary(p: Row) {
  const s = get(`SELECT COALESCE(SUM(views),0) v, COALESCE(SUM(orders),0) o, COALESCE(SUM(revenue),0) r FROM stats_daily WHERE page_id=? AND day>=date('now','-6 day')`, p.id)!;
  const draft = JSON.parse(p.draft);
  const design = draft.theme?.design ?? '';
  return {
    id: p.id, slug: p.slug, name: p.name, kind: p.kind ?? 'landing', country: p.country ?? '', store: storeOfPage(p), productId: p.product_id, showHiddenOffers: showsHidden(p), status: p.status, publishAt: p.publish_at, publishedAt: p.published_at, updatedAt: p.updated_at,
    hasUnpublished: p.status === 'published' && p.live !== p.draft, design, designName: designById(design)?.name ?? '', accent: draft.theme?.accent ?? '#0f766e',
    thumb: thumbOf(p.live || p.draft), views7: s.v, orders7: s.o, revenue7: s.r,
  };
}

/** The page's first picture, as its phone-size copy when one exists: what the page cards show. */
export function thumbOf(json: string): string {
  const m = /"((?:\/m\/[\w-]+\.(?:webp|png|jpe?g|gif))|(?:https:\/\/[^"\s]+?\.(?:webp|png|jpe?g)(?:\?[^"\s]*)?))"/i.exec(json ?? '');
  if (!m) return '';
  const src = m[1].replace(/\\u0026/g, '&');
  const r = get(`SELECT url480 FROM image_cache WHERE src=? AND status='done'`, src);
  return r?.url480 || src;
}

adminApp.get('/pages', (c) => c.json({ pages: all('SELECT * FROM pages WHERE workspace_id=? AND store_id=? ORDER BY updated_at DESC', c.get('user').workspace_id, hereStore(c)).map(summary) }));

const createBody = z.object({ name: z.string().trim().min(1, 'اسم الصفحة مطلوب').max(80), slug: z.string().optional(), productId: z.string().nullable().default(null), structure: z.string().optional(), design: z.string().optional() });

export function uniqueSlug(base: string): string {
  let s = base, n = 1;
  while (get('SELECT 1 x FROM pages WHERE slug=?', s) || get('SELECT 1 x FROM slug_history WHERE old_slug=?', s)) s = `${base}-${++n}`;
  return s;
}

adminApp.post('/pages', need('editor'), async (c) => {
  const parsed = createBody.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0].message }, 400);
  const b = parsed.data;
  // A new page is the store the person works in: its products, its token (and the store's country).
  const sid = hereStore(c), cc = storeCountry(sid);
  const product = b.productId ? await omsFor(sid).product(b.productId) : null;
  if (b.productId && !product) return c.json({ error: 'المنتج غير موجود في نظام الطلبات' }, 400);
  if (product && !productBelongs(product, cc)) return c.json({ error: wrongCountry(product.country, cc) }, 400);
  const slug = b.slug ? b.slug.trim().toLowerCase() : uniqueSlug(suggestSlug(product?.sku || b.name));
  const problem = slugProblem(slug);
  if (problem) return c.json({ error: problem }, 400);
  if (get('SELECT 1 x FROM pages WHERE slug=?', slug)) return c.json({ error: 'هذا الرابط مستخدم' }, 409);
  // A structure asked for by name is built as asked. With none, the page starts from the owner's default template (Settings).
  const tpl = b.structure ? { structure: b.structure, design: b.design ?? DESIGNS[0].id } : { ...defaultTemplateOf(c.get('user').workspace_id), ...(b.design ? { design: b.design } : {}) };
  const content: PageContent = STRUCTURES.some((s) => s.id === tpl.structure)
    ? buildContent(tpl.structure, tpl.design, product ?? undefined)
    : { v: 1, theme: themeSchema.parse({ ...(designById(b.design ?? '') ?? DESIGNS[0]).theme, design: b.design ?? DESIGNS[0].id }), sections: starterSections(), seo: { title: '', description: '', image: '', noindex: false } };
  const u = c.get('user'), id = uid(), now = Date.now();
  run('INSERT INTO pages(id,workspace_id,slug,name,product_id,draft,created_at,updated_at,country,store_id) VALUES(?,?,?,?,?,?,?,?,?,?)', id, u.workspace_id, slug, b.name, b.productId, JSON.stringify(content), now, now, cc, sid);
  audit(u.workspace_id, u.email, 'page.create', id, { slug });
  return c.json({ id, slug });
});

async function pageDetail(p: Row) {
  const exp = get(`SELECT * FROM experiments WHERE page_id=? AND status='running'`, p.id);
  return { ...summary(p), rev: p.rev, content: parseStored(p.draft), experiment: exp ? { id: exp.id, split: exp.split, content: parseStored(exp.content) } : null };
}

adminApp.get('/pages/:id', async (c) => { const p = pageOf(c); return p ? c.json(await pageDetail(p)) : c.json({ error: 'الصفحة غير موجودة' }, 404); });

/** A product of another country Pages sells in belongs to that country's pages. */
export const wrongCountry = (productCountry: string, cc: string) => `هالمنتج من ${countryName(productCountry)} وإنت شغّال على ${countryName(cc)}: بدّل البلد من فوق وأنشئ الصفحة هناك`;

function countdownRefused(content: PageContent, product: Awaited<ReturnType<Oms['product']>>): string | null {
  const wants = content.sections.some((s) => s.enabled && s.type === 'urgency' && s.countdown === 'offer');
  if (!wants) return null;
  const has = product?.offers.some((o) => o.endsAt && Date.parse(o.endsAt) > Date.now());
  return has ? null : 'العدّاد التلقائي يقرأ تاريخ انتهاء العرض، وما في عرض له تاريخ انتهاء بعد. حدّد تاريخ انتهاء للعرض أولاً، أو اختر المدة اليدوية.';
}

adminApp.put('/pages/:id/draft', need('editor'), async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const rl = rateLimit(`save:${p.workspace_id}`, 1200, 600_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return c.json({ error: `حفظ متكرر جدًا. أعد المحاولة بعد ${rl.retryAfter} ثانية` }, 429); }
  const b = await c.req.json().catch(() => null) as { content?: unknown; baseRev?: number } | null;
  if (!b) return c.json({ error: 'بيانات غير صالحة' }, 400);
  if (b.baseRev !== p.rev) return c.json({ error: 'الصفحة تعدّلت من نافذة أخرى', code: 'CONFLICT', rev: p.rev }, 409);
  const parsed = contentSchema.safeParse(b.content);
  if (!parsed.success) return c.json({ error: contentRefusal(parsed.error, b.content) }, 400);
  const product = p.product_id ? await omsFor(storeOfPage(p)).product(p.product_id, showsHidden(p)) : null;
  const refused = countdownRefused(parsed.data, product);
  if (refused) return c.json({ error: refused }, 400);
  const u = c.get('user');
  const today = new Date().toISOString().slice(0, 10);
  for (const s of parsed.data.sections) if (s.type === 'reviews') for (const it of s.items) if (it.text && !it.addedBy) { it.addedBy = u.email; it.addedAt = today; }
  const rev = p.rev + 1;
  run('UPDATE pages SET draft=?, rev=?, updated_at=? WHERE id=?', JSON.stringify(parsed.data), rev, Date.now(), p.id);
  return c.json({ rev });
});

const renderCtx = async (p: Row, content: PageContent) => {
  const oms = omsFor(storeOfPage(p));
  const product = p.product_id ? await oms.product(p.product_id, showsHidden(p)) : null;
  const geo = product ? await oms.geo(product.country) : null;
  return { mode: 'preview' as const, page: p as any, variant: 'a' as const, content, product, geo, brand: brandOf(p.workspace_id), catalog: catalogFor(p.workspace_id, p.id), pixels: [], canonical: '', islandSrc: '' };
};

adminApp.post('/pages/:id/render', async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const b = await c.req.json().catch(() => null);
  const parsed = contentSchema.safeParse(b);
  if (!parsed.success) return c.json({ error: contentRefusal(parsed.error, b) }, 400);
  return c.json({ ...renderFragment(await renderCtx(p, parsed.data)), treatment: parsed.data.theme.treatment });
});

function frameHeaders(c: Context) {
  c.header('Content-Security-Policy', `default-src 'self'; script-src 'self'; img-src 'self' data: https:${config.production ? '' : ' http:'}; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'self'${config.production ? '' : ' http://localhost:5173'}`);
  c.header('Cache-Control', 'no-store');
}

adminApp.get('/pages/:id/frame', async (c) => {
  const p = pageOf(c);
  if (!p) return c.text('Not found', 404);
  frameHeaders(c);
  return c.html(renderPage({ ...(await renderCtx(p, parseStored(p.draft))), previewSrc: `/a/${manifest.preview}` }));
});

adminApp.get('/design-preview/:design', (c) => {
  const design = designById(c.req.param('design'));
  if (!design) return c.text('Not found', 404);
  frameHeaders(c);
  c.header('Cache-Control', 'private, max-age=600');
  const content = buildContent(c.req.query('structure') ?? 'offer-first', design.id, { name: 'اسم منتجك هنا', images: [] });
  return c.html(renderPage({ mode: 'preview', page: { id: 'x', slug: 'x', name: design.name }, variant: 'a', content, product: {
    id: 'demo', sku: 'demo', name: 'اسم منتجك هنا', description: '', images: [], basePrice: 25, currency: 'JOD', minorUnit: 3, country: 'JO', storeName: '', status: 'ACTIVE', storeActive: true, availableStock: null,
    offers: [{ id: 'a', name: 'قطعة واحدة', quantity: 1, freeQuantity: 0, price: 25, listPrice: null, compareAtPrice: null, isDefault: false, deliveryIncluded: true, endsAt: null, sortOrder: 0 }, { id: 'b', name: 'قطعتان', quantity: 2, freeQuantity: 0, price: 45, listPrice: 50, compareAtPrice: null, isDefault: true, deliveryIncluded: true, endsAt: null, sortOrder: 1 }],
  }, geo: null, brand: { name: '', logo: '', phone: '', whatsapp: '' }, catalog: [], pixels: [], canonical: '', islandSrc: '' }));
});

adminApp.post('/pages/:id/preview-token', need('editor'), (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  return c.json({ url: `${config.publicBase}/lp/${p.slug}?p=${signPreview(p.id)}` });
});

adminApp.post('/pages/:id/publish', need('publisher'), async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  if (!p.product_id) return c.json({ error: 'اربط الصفحة بمنتج قبل النشر حتى تستقبل طلبات' }, 400);
  const product = await omsFor(storeOfPage(p)).product(p.product_id, showsHidden(p));
  if (!product) return c.json({ error: 'تعذر قراءة المنتج من نظام الطلبات' }, 400);
  const refused = countdownRefused(parseStored(p.draft), product);
  if (refused) return c.json({ error: refused }, 400);
  publishPage(p, c.get('user').email);
  // The first visitor should already get the light pictures and the cut-down fonts.
  try { const live = get('SELECT * FROM pages WHERE id=?', p.id)!; const html = await buildPublicHtml(live, parseStored(live.live)); await compressNow(html); await finishPublic(html); purgePage(p.id); } catch (e) { console.error('[publish] warm-up', e); }
  return c.json(await pageDetail(get('SELECT * FROM pages WHERE id=?', p.id)!));
});

// ── what the first screen of this draft weighs on a phone ──
/**
 * THE FIRST LOAD: the page (HTML with its CSS inline), its script, and the hero picture at its 720 width (AVIF where it
 * exists, as a phone gets it). Every other picture loads lazily as it is scrolled to: its total is told apart, not counted.
 * Fonts are told apart too (they arrive with the text, cut down to the page's own letters).
 */
export const WEIGHT_BUDGET = 110 * 1024;
let islandGz = 0;
function fileBytes(url: string): number {
  const path = url.startsWith('/a/fs/') ? join(config.dataDir, 'fonts', url.slice(6)) : url.startsWith('/a/') ? join('dist/public', url.slice(3)) : url.startsWith('/m/') ? join(config.dataDir, 'media', url.slice(3)) : '';
  return path && existsSync(path) ? statSync(path).size : 0;
}
/** What a picture weighs at the width a phone's first screen shows it: the main variant's AVIF (else WebP), else its file. */
function mainBytes(src: string): number {
  const r = compressible(src) ? ready(src) : null;
  if (r?.variants?.length) { const m = mainVariant(r.variants); return m.avifBytes ?? m.webpBytes; }
  return r ? fileBytes(r.url) : src.startsWith('/m/') ? fileBytes(src) : 0;
}
adminApp.get('/pages/:id/weight', async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const content = parseStored(p.draft);
  const raw = heroFirst(await buildPublicHtml(p, content));
  const { html, map } = await subsetFontsMap(localizeImages(raw));
  if (!islandGz && manifest.lp && existsSync(join('dist/public', manifest.lp))) islandGz = gzipSync(readFileSync(join('dist/public', manifest.lp))).length;
  // What a phone downloads: the body font in both weights; a separate headline font only in bold, since headlines are bold.
  const body = fontByKey(content.theme.font), head = fontByKey(content.theme.headingFont || content.theme.font);
  const needed = new Set<string>();
  for (const [f, weights] of [[body, body?.weights ?? []], [head, head ? [head.weights[1]] : []]] as const) {
    if (!f?.pkg) continue;
    for (const w of weights) { const x = fontFiles(f, w); needed.add(x.arabic); needed.add(x.latin); }
  }
  const fonts = [...needed].map((file) => map[file] ?? `/a/f/${file}`);
  const fontBytes = fonts.reduce((n, u) => n + fileBytes(u), 0);
  // The pictures as the page states them (before their copies are swapped in): the hero, and the rest.
  const unesc = (x: string) => x.replace(/&amp;/g, '&');
  const imgs = [...raw.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  const srcOf = (tag: string) => unesc(/\ssrc="([^"]+)"/.exec(tag)?.[1] ?? '');
  const heroTag = imgs.find((t) => t.includes('fetchpriority="high"'));
  const bgHero = /class="s hero" data-v="worldFirst"[^>]*url\(&#39;([^&]+)&#39;\)/.exec(raw)?.[1];
  const heroSrc = heroTag ? srcOf(heroTag) : bgHero ?? '';
  const waiting = (src: string) => !!src && compressible(src) && !ready(src)?.variants?.length;
  const pending = [heroSrc, ...imgs.filter((t) => t !== heroTag).map(srcOf)].filter(waiting).length;
  const hero = heroSrc ? mainBytes(heroSrc) : 0;
  const rest = imgs.filter((t) => t !== heroTag).map(srcOf).filter(Boolean);
  const parts = { html: gzipSync(html).length, js: islandGz, hero };
  return c.json({
    total: parts.html + parts.js + parts.hero, budget: WEIGHT_BUDGET, parts,
    fonts: { files: fonts.length, bytes: fontBytes },
    later: { count: rest.length, bytes: rest.reduce((n, src) => n + mainBytes(src), 0) }, pending,
  });
});

/**
 * «صورة المشاركة»: does the picture a chat or a feed shows for this page belong to ANOTHER product than the page's own?
 * `?image=` is the picture in the editor now (else the draft's, else the product's first, as the page itself picks).
 * A picture is another product's when the media library ties it to that product, or it is one of that product's own
 * pictures in the OMS and not this one's. A picture of unknown origin is not called wrong.
 */
adminApp.get('/pages/:id/og-check', async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  if (!p.product_id) return c.json({ warning: null });
  const oms = omsFor(storeOfPage(p));
  const own = await oms.product(p.product_id).catch(() => null);
  const asked = (c.req.query('image') ?? '').trim();
  const image = asked || (parseStored(p.draft).seo?.image ?? '') || own?.images?.[0] || '';
  if (!image || own?.images?.includes(image)) return c.json({ warning: null });
  const tagged = get('SELECT product_id FROM media WHERE workspace_id=? AND url=? AND product_id IS NOT NULL', p.workspace_id, image)?.product_id as string | undefined;
  let other: { id: string; name: string } | null = null;
  if (tagged && tagged !== p.product_id) {
    other = { id: tagged, name: (await oms.product(tagged).catch(() => null))?.name ?? '' };
  } else if (!tagged) {
    const list = await oms.listProducts().catch(() => []);
    const hit = list.find((x) => x.id !== p.product_id && (x.images ?? []).includes(image));
    if (hit) other = { id: hit.id, name: hit.name };
  }
  if (!other) return c.json({ warning: null });
  return c.json({ warning: `صورة المشاركة لمنتج تاني${other.name ? ` («${other.name}»)` : ''}، مش لـ«${own?.name ?? 'منتج الصفحة'}». اللي بيشوف الرابط بواتساب أو فيسبوك رح يشوف المنتج الغلط.`, otherProductId: other.id });
});

adminApp.post('/pages/:id/schedule', need('publisher'), async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const { at } = await c.req.json().catch(() => ({})) as { at?: number | null };
  if (at == null) run('UPDATE pages SET publish_at=NULL WHERE id=?', p.id);
  else {
    if (typeof at !== 'number' || at <= Date.now()) return c.json({ error: 'اختر وقتًا في المستقبل' }, 400);
    if (!p.product_id) return c.json({ error: 'اربط الصفحة بمنتج قبل الجدولة' }, 400);
    run('UPDATE pages SET publish_at=? WHERE id=?', at, p.id);
  }
  audit(p.workspace_id, c.get('user').email, 'page.schedule', p.id, { at });
  return c.json({ publishAt: at ?? null });
});

adminApp.post('/pages/:id/unpublish', need('publisher'), (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  run(`UPDATE pages SET status='paused', publish_at=NULL, updated_at=? WHERE id=?`, Date.now(), p.id);
  purgePage(p.id);
  audit(p.workspace_id, c.get('user').email, 'page.unpublish', p.id);
  return c.json({ ok: true });
});

adminApp.post('/pages/:id/duplicate', need('editor'), (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const id = uid(), now = Date.now(), slug = uniqueSlug(`${p.slug.slice(0, 50)}-copy`);
  run('INSERT INTO pages(id,workspace_id,slug,name,product_id,draft,created_at,updated_at,country,kind,store_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, p.workspace_id, slug, `${p.name} (نسخة)`, p.product_id, p.draft, now, now, orDefault(p.country), p.kind ?? 'landing', storeOfPage(p));
  audit(p.workspace_id, c.get('user').email, 'page.duplicate', id, { from: p.id });
  return c.json({ id, slug });
});

adminApp.delete('/pages/:id', need('owner'), (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  if (p.status === 'published') return c.json({ error: 'أوقف نشر الصفحة قبل حذفها' }, 400);
  run('DELETE FROM pages WHERE id=?', p.id);
  audit(p.workspace_id, c.get('user').email, 'page.delete', p.id, { slug: p.slug });
  return c.json({ ok: true });
});

adminApp.patch('/pages/:id/settings', need('editor'), async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const b = await c.req.json().catch(() => ({})) as { name?: string; slug?: string; productId?: string | null; showHiddenOffers?: unknown };
  if (b.showHiddenOffers !== undefined && typeof b.showHiddenOffers !== 'boolean') return c.json({ error: 'بيانات غير صالحة' }, 400);
  const u = c.get('user');
  if (b.slug !== undefined && b.slug !== p.slug) {
    const slug = b.slug.trim().toLowerCase();
    const problem = slugProblem(slug);
    if (problem) return c.json({ error: problem }, 400);
    if (get('SELECT 1 x FROM pages WHERE slug=? AND id<>?', slug, p.id)) return c.json({ error: 'هذا الرابط مستخدم' }, 409);
    tx(() => {
      run('DELETE FROM slug_history WHERE old_slug=?', slug);
      run('INSERT OR REPLACE INTO slug_history(old_slug,page_id) VALUES(?,?)', p.slug, p.id);
      run('UPDATE pages SET slug=? WHERE id=?', slug, p.id);
    });
    audit(p.workspace_id, u.email, 'page.slug', p.id, { from: p.slug, to: slug });
  }
  if (typeof b.name === 'string' && b.name.trim()) run('UPDATE pages SET name=? WHERE id=?', b.name.trim().slice(0, 80), p.id);
  if (b.productId !== undefined) {
    const product = b.productId ? await omsFor(storeOfPage(p)).product(b.productId) : null;
    if (b.productId && !product) return c.json({ error: 'المنتج غير موجود في نظام الطلبات' }, 400);
    if (product && !productBelongs(product, storeCountry(storeOfPage(p)))) return c.json({ error: wrongCountry(product.country, storeCountry(storeOfPage(p))) }, 400);
    run('UPDATE pages SET product_id=? WHERE id=?', b.productId, p.id);
  }
  // «إظهار العرض المخفي»: this page alone reads the OMS's hidden offers; the page's cached HTML is dropped below.
  if (typeof b.showHiddenOffers === 'boolean' && b.showHiddenOffers !== showsHidden(p)) {
    run('UPDATE pages SET show_hidden_offers=? WHERE id=?', b.showHiddenOffers ? 1 : 0, p.id);
    audit(p.workspace_id, u.email, 'page.hidden_offers', p.id, { on: b.showHiddenOffers });
  }
  purgePage(p.id);
  return c.json(summary(get('SELECT * FROM pages WHERE id=?', p.id)!));
});

adminApp.get('/pages/:id/versions', (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  return c.json({ versions: all('SELECT id,n,by_email,created_at FROM page_versions WHERE page_id=? ORDER BY n DESC', p.id) });
});

adminApp.post('/pages/:id/versions/:vid/restore', need('editor'), async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const v = get('SELECT * FROM page_versions WHERE id=? AND page_id=?', c.req.param('vid'), p.id);
  if (!v) return c.json({ error: 'النسخة غير موجودة' }, 404);
  run('UPDATE pages SET draft=?, rev=rev+1, updated_at=? WHERE id=?', v.content, Date.now(), p.id);
  audit(p.workspace_id, c.get('user').email, 'page.restore_draft', p.id, { version: v.n });
  return c.json(await pageDetail(get('SELECT * FROM pages WHERE id=?', p.id)!));
});

// ── A/B ─────────────────────────────────────────────────────────────────
function zTest(va: number, oa: number, vb: number, ob: number): number | null {
  if (va < 100 || vb < 100) return null;
  const pa = oa / va, pb = ob / vb, p = (oa + ob) / (va + vb);
  const se = Math.sqrt(p * (1 - p) * (1 / va + 1 / vb));
  return se === 0 ? null : (pb - pa) / se;
}

adminApp.get('/pages/:id/experiment', (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const exp = get(`SELECT * FROM experiments WHERE page_id=? AND status='running'`, p.id);
  if (!exp) return c.json({ experiment: null });
  const day = new Date(exp.created_at).toISOString().slice(0, 10);
  const row = (v: string) => get('SELECT COALESCE(SUM(views),0) views, COALESCE(SUM(orders),0) orders, COALESCE(SUM(revenue),0) revenue FROM stats_daily WHERE page_id=? AND variant=? AND day>=?', p.id, v, day)!;
  const a = row('a'), b = row('b');
  const z = zTest(a.views, a.orders, b.views, b.orders);
  return c.json({ experiment: { id: exp.id, split: exp.split, a, b, confident: z != null && Math.abs(z) >= 1.96, leader: z == null ? null : z > 0 ? 'b' : 'a' } });
});

adminApp.post('/pages/:id/experiment', need('publisher'), (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  if (p.status !== 'published') return c.json({ error: 'انشر الصفحة أولًا لتبدأ التجربة' }, 400);
  if (get(`SELECT 1 x FROM experiments WHERE page_id=? AND status='running'`, p.id)) return c.json({ error: 'في تجربة شغالة بالفعل' }, 409);
  run(`INSERT INTO experiments(id,page_id,status,split,content,created_at) VALUES(?,?,'running',50,?,?)`, uid(), p.id, p.live, Date.now());
  purgePage(p.id);
  audit(p.workspace_id, c.get('user').email, 'experiment.start', p.id);
  return c.json({ ok: true });
});

adminApp.put('/pages/:id/experiment', need('publisher'), async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const b = await c.req.json().catch(() => null) as { content?: unknown; split?: number } | null;
  if (!b) return c.json({ error: 'بيانات غير صالحة' }, 400);
  if (b.content !== undefined) {
    const parsed = contentSchema.safeParse(b.content);
    if (!parsed.success) return c.json({ error: contentRefusal(parsed.error, b.content) }, 400);
    run(`UPDATE experiments SET content=? WHERE page_id=? AND status='running'`, JSON.stringify(parsed.data), p.id);
  }
  if (typeof b.split === 'number' && b.split >= 5 && b.split <= 95) run(`UPDATE experiments SET split=? WHERE page_id=? AND status='running'`, Math.round(b.split), p.id);
  purgePage(p.id);
  return c.json({ ok: true });
});

adminApp.delete('/pages/:id/experiment', need('publisher'), async (c) => {
  const p = pageOf(c);
  if (!p) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const winner = c.req.query('winner') === 'b' ? 'b' : 'a';
  const exp = get(`SELECT * FROM experiments WHERE page_id=? AND status='running'`, p.id);
  if (!exp) return c.json({ error: 'لا توجد تجربة شغالة' }, 404);
  run(`UPDATE experiments SET status='ended', winner=?, ended_at=? WHERE id=?`, winner, Date.now(), exp.id);
  if (winner === 'b') {
    run('UPDATE pages SET draft=?, rev=rev+1 WHERE id=?', exp.content, p.id);
    publishPage(get('SELECT * FROM pages WHERE id=?', p.id)!, c.get('user').email);
  }
  purgePage(p.id);
  audit(p.workspace_id, c.get('user').email, 'experiment.end', p.id, { winner });
  return c.json(await pageDetail(get('SELECT * FROM pages WHERE id=?', p.id)!));
});

// ── pixels ──────────────────────────────────────────────────────────────
const PIXEL_RULES: Record<string, RegExp> = {
  META: /^\d{15,16}$/, TIKTOK: /^[A-Z0-9]{10,30}$/,
  SNAPCHAT: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  GOOGLE: /^(G|AW|GT)-[A-Z0-9]+(\/[\w-]+)?$/,
};
export const pixelView = (p: Row) => ({ id: p.id, platform: p.platform, pixelId: p.pixel_id, name: p.name, enabled: !!p.enabled, pageIds: p.page_ids ? JSON.parse(p.page_ids) : null,
  scope: scopeOf(p), country: p.country ?? null, capiDataset: p.capi_dataset ?? '', store: p.store_id ?? null,
  orderEvent: p.order_event, sendViewContent: !!p.send_view, sendAddToCart: !!p.send_atc, sendInitiateCheckout: !!p.send_ic, capiOn: p.capi_on, capiTestCode: p.capi_test_code ?? '', capiHint: p.capi_token ? secretHint(decrypt(p.capi_token)) : '',
  status: pixelStatus(p) });

adminApp.get('/pixels', (c) => {
  const ws = c.get('user').workspace_id, sid = hereStore(c);
  return c.json({
    // This store's pixels, and those from before stores that still fire on every store (until moved to one).
    pixels: all('SELECT * FROM pixels WHERE workspace_id=? AND (store_id IS NULL OR store_id=?) ORDER BY created_at', ws, sid).map(pixelView),
    // What the scope picker offers: this store's pages, and the markets.
    pages: all('SELECT id, name, kind, country FROM pages WHERE workspace_id=? AND store_id=? ORDER BY updated_at DESC', ws, sid).map((p) => ({ id: p.id, name: p.name, kind: p.kind ?? 'landing', country: p.country ?? '' })),
    countries: COUNTRIES,
    store: sid,
    stores: allStores().map((s) => ({ id: s.id, name: s.name, country: s.country, countryName: countryName(s.country) })),
  });
});

adminApp.post('/pixels', need('editor'), async (c) => {
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const rule = PIXEL_RULES[b.platform];
  if (!rule) return c.json({ error: 'منصة غير مدعومة' }, 400);
  const pixelId = String(b.pixelId ?? '').trim();
  if (!rule.test(pixelId)) return c.json({ error: 'معرّف البكسل غير صالح لهذه المنصة' }, 400);
  const u = c.get('user');
  if (get('SELECT 1 x FROM pixels WHERE workspace_id=? AND platform=? AND pixel_id=?', u.workspace_id, b.platform, pixelId)) return c.json({ error: 'هذا البكسل مضاف بالفعل' }, 409);
  const id = uid();
  // A new pixel is the store the person works in: it fires on that store's pages only.
  run('INSERT INTO pixels(id,workspace_id,platform,pixel_id,name,created_at,store_id) VALUES(?,?,?,?,?,?,?)', id, u.workspace_id, b.platform, pixelId, String(b.name ?? b.platform).slice(0, 60), Date.now(), hereStore(c));
  audit(u.workspace_id, u.email, 'pixel.create', id, { platform: b.platform });
  purgePage();
  return c.json(pixelView(get('SELECT * FROM pixels WHERE id=?', id)!));
});

adminApp.patch('/pixels/:id', need('editor'), async (c) => {
  const u = c.get('user');
  const p = get('SELECT * FROM pixels WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!p) return c.json({ error: 'البكسل غير موجود' }, 404);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  if (b.orderEvent !== undefined && !['Purchase', 'Lead'].includes(b.orderEvent)) return c.json({ error: 'قيمة غير صالحة' }, 400);
  if (b.capiOn !== undefined && !['created', 'confirmed', 'delivered'].includes(b.capiOn)) return c.json({ error: 'قيمة غير صالحة' }, 400);
  if (b.scope !== undefined && !(SCOPES as string[]).includes(b.scope)) return c.json({ error: 'قيمة غير صالحة' }, 400);
  if (b.scope === 'COUNTRY' && !COUNTRIES.some((x) => x.code === b.country)) return c.json({ error: 'اختر البلد' }, 400);
  if (b.scope === 'PAGES' && !(Array.isArray(b.pageIds) && b.pageIds.length) && !p.page_ids) return c.json({ error: 'اختر الصفحة' }, 400);
  if (b.pageIds !== undefined && b.pageIds !== null && !(Array.isArray(b.pageIds) && b.pageIds.every((x: unknown) => typeof x === 'string' && x.length <= 64))) return c.json({ error: 'قيمة غير صالحة' }, 400);
  // «المتجر»: a pixel from before stores (every store) is given to one store; a store's pixel stays in its store.
  if (b.store !== undefined && (p.store_id || !isStore(b.store))) return c.json({ error: p.store_id ? 'البكسل لمتجر من قبل' : 'المتجر غير موجود' }, 400);
  // A Meta token is checked with Meta first: a refused one is not kept, and nothing else in this request is saved.
  if (typeof b.capiToken === 'string' && b.capiToken.trim() && p.platform === 'META') {
    const v = await verifyMetaToken(p.capi_dataset || p.pixel_id, b.capiToken.trim());
    if (!v.ok) return c.json({ error: v.error, diagnostic: v.diagnostic }, 400);
  }
  if (b.enabled !== undefined) run('UPDATE pixels SET enabled=? WHERE id=?', b.enabled ? 1 : 0, p.id);
  if (b.name !== undefined) run('UPDATE pixels SET name=? WHERE id=?', String(b.name).slice(0, 60), p.id);
  if (b.orderEvent !== undefined) run('UPDATE pixels SET order_event=? WHERE id=?', b.orderEvent, p.id);
  if (b.sendViewContent !== undefined) run('UPDATE pixels SET send_view=? WHERE id=?', b.sendViewContent ? 1 : 0, p.id);
  if (b.sendAddToCart !== undefined) run('UPDATE pixels SET send_atc=? WHERE id=?', b.sendAddToCart ? 1 : 0, p.id);
  if (b.sendInitiateCheckout !== undefined) run('UPDATE pixels SET send_ic=? WHERE id=?', b.sendInitiateCheckout ? 1 : 0, p.id);
  if (b.pageIds !== undefined) run('UPDATE pixels SET page_ids=? WHERE id=?', b.pageIds ? JSON.stringify(b.pageIds) : null, p.id);
  // The old way to scope: a page list (or null = all pages) sets the scope with it, as it always meant.
  if (b.pageIds !== undefined && b.scope === undefined) run('UPDATE pixels SET scope=? WHERE id=?', b.pageIds ? 'PAGES' : 'ALL', p.id);
  if (b.scope !== undefined) run('UPDATE pixels SET scope=?, country=? WHERE id=?', b.scope, b.scope === 'COUNTRY' ? b.country : null, p.id);
  if (b.capiOn !== undefined) run('UPDATE pixels SET capi_on=? WHERE id=?', b.capiOn, p.id);
  if (b.store !== undefined) run('UPDATE pixels SET store_id=? WHERE id=?', b.store, p.id);
  if (b.capiTestCode !== undefined) run('UPDATE pixels SET capi_test_code=? WHERE id=?', String(b.capiTestCode).trim().slice(0, 40) || null, p.id);
  if (typeof b.capiToken === 'string') {
    if (p.platform === 'GOOGLE' && !p.pixel_id.startsWith('G-')) return c.json({ error: 'التحويلات من الخادم لجوجل تحتاج معرّف Analytics يبدأ بـ G-' }, 400);
    run('UPDATE pixels SET capi_token=? WHERE id=?', b.capiToken.trim() ? encrypt(b.capiToken.trim()) : null, p.id);
  }
  audit(u.workspace_id, u.email, 'pixel.update', p.id, Object.keys(b)); // keys only: a token value never enters the log
  purgePage();
  return c.json(pixelView(get('SELECT * FROM pixels WHERE id=?', p.id)!));
});

adminApp.delete('/pixels/:id', need('editor'), (c) => {
  const u = c.get('user');
  const p = get('SELECT * FROM pixels WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!p) return c.json({ error: 'البكسل غير موجود' }, 404);
  run('DELETE FROM conversions WHERE pixel_row=?', p.id);
  run('DELETE FROM cc_sends WHERE pixel_row=?', p.id);
  run('DELETE FROM custom_conversions WHERE pixel_row=?', p.id);
  run('DELETE FROM pixels WHERE id=?', p.id);
  audit(u.workspace_id, u.email, 'pixel.delete', p.id);
  purgePage();
  return c.json({ ok: true });
});

// ── domains ─────────────────────────────────────────────────────────────
const domainView = (d: Row) => ({ id: d.id, host: d.host, pageId: d.page_id, verified: !!d.verified_at, lastResult: d.last_result, lastCheckedAt: d.last_checked_at, txtName: `_zaki-verify.${d.host}`, txtValue: domainToken(d.workspace_id, d.host), edgeIpv4: config.edgeIpv4, edgeCname: config.edgeCname });
adminApp.get('/domains', (c) => c.json({ domains: all('SELECT * FROM domains WHERE workspace_id=? ORDER BY created_at DESC', c.get('user').workspace_id).map(domainView) }));
adminApp.post('/domains', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { host?: string; pageId?: string };
  const host = normalizeHost(b.host ?? '');
  if (!host) return c.json({ error: 'اكتب نطاقًا صحيحًا، مثل shop.example.com' }, 400);
  if (!get('SELECT 1 x FROM pages WHERE id=? AND workspace_id=?', b.pageId, u.workspace_id)) return c.json({ error: 'اختر صفحة' }, 400);
  if (get('SELECT 1 x FROM domains WHERE host=?', host)) return c.json({ error: 'هذا النطاق مضاف بالفعل' }, 409);
  const id = uid();
  run('INSERT INTO domains(id,workspace_id,page_id,host,created_at) VALUES(?,?,?,?,?)', id, u.workspace_id, b.pageId, host, Date.now());
  audit(u.workspace_id, u.email, 'domain.create', id, { host });
  return c.json(domainView(get('SELECT * FROM domains WHERE id=?', id)!));
});
adminApp.post('/domains/:id/verify', need('owner'), async (c) => {
  const d = get('SELECT * FROM domains WHERE id=? AND workspace_id=?', c.req.param('id'), c.get('user').workspace_id);
  if (!d) return c.json({ error: 'النطاق غير موجود' }, 404);
  const r = await verifyDomain(d);
  return c.json({ ...domainView(get('SELECT * FROM domains WHERE id=?', d.id)!), state: r.state, message: r.message });
});
adminApp.delete('/domains/:id', need('owner'), (c) => {
  const u = c.get('user');
  const d = get('SELECT * FROM domains WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!d) return c.json({ error: 'النطاق غير موجود' }, 404);
  run('DELETE FROM domains WHERE id=?', d.id);
  audit(u.workspace_id, u.email, 'domain.delete', d.id, { host: d.host });
  return c.json({ ok: true });
});

// ── analytics ───────────────────────────────────────────────────────────
// (served from admin-analytics.ts)

// ── settings ────────────────────────────────────────────────────────────
const workspaceSettings = (workspaceId: string): Record<string, any> => JSON.parse(get('SELECT settings FROM workspaces WHERE id=?', workspaceId)?.settings ?? '{}');

/** «القالب الافتراضي»: what a new page starts from when no template is picked. The owner's stored choice, else Vara. */
export const defaultTemplateOf = (workspaceId: string): TemplateChoice => validTemplate(workspaceSettings(workspaceId).defaultTemplate) ?? { ...INITIAL_DEFAULT_TEMPLATE };

adminApp.get('/default-template', (c) => c.json(defaultTemplateOf(c.get('user').workspace_id)));
adminApp.get('/settings', (c) => c.json({ ...workspaceSettings(c.get('user').workspace_id), defaultTemplate: defaultTemplateOf(c.get('user').workspace_id) }));
adminApp.put('/settings', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const template = validTemplate(b.defaultTemplate);
  if (b.defaultTemplate !== undefined && !template) return c.json({ error: 'القالب الافتراضي غير موجود في مكتبة القوالب' }, 400);
  const s = {
    name: String(b.name ?? '').slice(0, 80), logo: String(b.logo ?? '').slice(0, 2048),
    phone: String(b.phone ?? '').slice(0, 40), whatsapp: String(b.whatsapp ?? '').replace(/[^+\d]/g, '').slice(0, 30),
    messenger: String(b.messenger ?? '').trim().replace(/^https?:\/\/(www\.)?(m\.me|facebook\.com)\//i, '').replace(/[/?#].*$/, '').replace(/[^\w.-]/g, '').slice(0, 80),
    consentRequired: !!b.consentRequired,
    testPhones: (Array.isArray(b.testPhones) ? b.testPhones : []).map((x) => String(x).replace(/\D/g, '').slice(-9)).filter((x) => x.length === 9).slice(0, 50),
    duplicateHours: Math.min(720, Math.max(0, Math.round(Number(b.duplicateHours ?? 24)) || 0)),
    // The assistant's orders reach the order system as plain new orders; the team confirms them (chat.ts).
    botConfirmsAsNew: !!b.botConfirmsAsNew,
    // The template a new page starts from. A body that does not carry one (an older screen) leaves the stored choice alone; a wrong one is refused.
    ...(b.defaultTemplate === undefined ? (workspaceSettings(u.workspace_id).defaultTemplate ? { defaultTemplate: workspaceSettings(u.workspace_id).defaultTemplate } : {}) : { defaultTemplate: template }),
  };
  run('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify(s), u.workspace_id);
  purgePage();
  audit(u.workspace_id, u.email, 'settings.update');
  return c.json({ ...s, defaultTemplate: defaultTemplateOf(u.workspace_id) });
});

// ── the model's API key: write-only. The API says whether one is saved and where the key in use comes from, never the key. ──
const aiKeyView = () => { const { source } = aiKey(); return { set: source === 'settings', source, envSet: envAiKeySet() }; };
adminApp.get('/settings/ai-key', (c) => c.json(aiKeyView()));
adminApp.put('/settings/ai-key', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { key?: unknown };
  const key = typeof b.key === 'string' ? b.key.trim() : '';
  const problem = aiKeyProblem(key);
  if (problem) return c.json({ error: problem }, 400);
  saveAiKey(key);
  audit(u.workspace_id, u.email, 'settings.ai_key', undefined, { saved: true });
  return c.json(aiKeyView());
});
adminApp.delete('/settings/ai-key', need('owner'), (c) => {
  const u = c.get('user');
  clearAiKey();
  audit(u.workspace_id, u.email, 'settings.ai_key', undefined, { saved: false });
  return c.json(aiKeyView());
});
/** «اختبر»: the key just typed (not saved yet), or the one in use. */
adminApp.post('/settings/ai-key/test', need('owner'), async (c) => {
  if (!rateLimit(`ai_key_test:${c.get('user').workspace_id}`, 20, 600_000).ok) return c.json({ ok: false, error: 'تجارب كتير ورا بعض، استنى شوي' }, 429);
  const b = await c.req.json().catch(() => ({})) as { key?: unknown };
  const typed = typeof b.key === 'string' ? b.key.trim() : '';
  if (typed && aiKeyProblem(typed)) return c.json({ ok: false, error: aiKeyProblem(typed) });
  const key = typed || aiKey().key;
  if (!key) return c.json({ ok: false, error: 'ما في مفتاح لنجرّبه' });
  return c.json(await pingModel(key));
});

// ── the OMS system tokens («الربط بنظام الطلبات»), one per store: write-only, owner-only. The API says whether one is
// saved, where the token in use comes from and the saved one's last 4 characters (the contract's «محفوظ ✓ · آخر 4
// خانات»), never the token. `store` (query or body) names the store, `country` that country's main store (its id is the
// country's code, as before stores); left out, the store the owner works in. ──
const countryOf = (c: Context<Env>, store: unknown, country?: unknown): string | null =>
  store !== undefined && store !== null && store !== '' ? (isStore(store) ? store : null)
    : country === undefined || country === null || country === '' ? hereStore(c) : isCountry(country) ? country : null;
const storeView = (sid: string) => { const s = storeById(sid); return { store: sid, storeName: s?.name ?? '', main: s?.main ?? true, ...omsTokenView(sid) }; };
const tokenView = (cc: string) => ({ country: cc, name: countryName(cc), ...storeView(cc), stores: storesOf(cc).map((s) => storeView(s.id)) });
adminApp.get('/settings/oms-token', need('owner'), (c) => {
  const cc = countryOf(c, c.req.query('store'), c.req.query('country'));
  return cc ? c.json(omsTokenView(cc)) : c.json({ error: 'المتجر غير موجود' }, 400);
});
/**
 * A store carries the name of its store in the OMS (the owner, 02/12: «اسامي المتاجر نفس الاسامي اللي بالoms»): a store whose
 * token is bound to ONE OMS store takes that store's name, and is tied to it. So does a country's ONLY store here whose
 * token reaches only one OMS store of that country, even if it reaches other countries' too (the key from before
 * countries, kept in the environment: the owner, 02/12, «متجر سوريا … يكون باسمه الحقيقي»). A token that sees several
 * stores of the country names nothing; a name another store of the country already has is left alone. Never throws.
 */
export async function syncStoreNames(): Promise<void> {
  for (const s of allStores()) {
    try {
      const token = omsToken(s.id).token;
      const seen = token ? await tokenStores(token) : null;
      if (!seen) continue;
      const mine = seen.filter((x) => x.country === s.country);
      const own = seen.length === 1 && mine.length === 1 ? mine[0] : mine.length === 1 && storesOf(s.country).length === 1 ? mine[0] : null;
      if (!own) continue;
      const name = String(own.name ?? '').trim().slice(0, 40);
      if (!storeNameProblem(name) && name !== s.name && !storesOf(s.country).some((x) => x.id !== s.id && x.name === name)) renameStore(s.id, name);
      if (!s.omsStoreId && !allStores().some((x) => x.omsStoreId === own.id)) linkOmsStore(s.id, own.id);
    } catch { /* the next look tries again */ }
  }
}
setTimeout(() => { void syncStoreNames(); }, 3000).unref?.();

/** Every country with its stores and each store's token state: the card «الربط بنظام الطلبات». */
adminApp.get('/settings/oms-tokens', need('owner'), async (c) => {
  await syncStoreNames();
  return c.json({ countries: countries().map(tokenView), choices: COUNTRIES.filter((x) => !countries().includes(x.code)) });
});

/**
 * Before a token is kept for a country: it must open the OMS, and the products it lists must not all be another
 * country's (the key bound to Jordan pasted under Syria). A key that lists no product, or several countries (an
 * every-country key), is accepted: the owner chose the country.
 */
async function tokenRefusal(sid: string, token: string): Promise<string> {
  // One key, one store: a token already saved for another store would send this store's orders as that store's.
  const other = allStores().find((s) => s.id !== sid && omsToken(s.id).token === token);
  if (other) return `هالتوكن محفوظ لـ«${other.name}» (${countryName(other.country)}): كل متجر بدّه توكن خاص فيه من نظام الطلبات`;
  const cc = storeCountry(sid);
  const ping = await pingOms(token);
  if (!ping.ok) return ping.error;
  const seen = await tokenCountries(token);
  if (seen && seen.length && !seen.includes(cc)) return `هالتوكن لـ${seen.map(countryName).join(' و')} مش لـ${countryName(cc)}: اعمل توكن لـ${countryName(cc)} من نظام الطلبات «الإعدادات ← توكنات الأنظمة» واختار البلد`;
  return '';
}
function tokenChanged(sid: string) {
  invalidate();
  // Orders and carts of this store that waited on a refused token go on the next tick, not after their back-off.
  run(`UPDATE orders SET next_at=? WHERE status='queued' AND page_id IN (SELECT id FROM pages WHERE store_id=?)`, Date.now(), sid);
  retryCartsNow();
}
adminApp.put('/settings/oms-token', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { token?: unknown; country?: unknown; store?: unknown };
  const cc = countryOf(c, b.store, b.country);
  if (!cc) return c.json({ error: 'المتجر غير موجود' }, 400);
  const token = typeof b.token === 'string' ? b.token.trim() : '';
  const problem = omsTokenProblem(token);
  if (problem) return c.json({ error: problem }, 400);
  // A token is checked only when other stores exist: a one-store install keeps exactly what it always did.
  if (allStores().length > 1) { const why = await tokenRefusal(cc, token); if (why) return c.json({ error: why }, 400); }
  saveOmsToken(cc, token);
  tokenChanged(cc);
  await syncStoreNames();
  audit(u.workspace_id, u.email, 'settings.oms_token', cc, { saved: true });
  return c.json(omsTokenView(cc));
});
adminApp.delete('/settings/oms-token', need('owner'), (c) => {
  const u = c.get('user');
  const cc = countryOf(c, c.req.query('store'), c.req.query('country'));
  if (!cc) return c.json({ error: 'المتجر غير موجود' }, 400);
  clearOmsToken(cc);
  invalidate();
  audit(u.workspace_id, u.email, 'settings.oms_token', cc, { saved: false });
  return c.json(omsTokenView(cc));
});
/** «اختبر الربط»: the token just typed (not saved yet), or the one in use for that country. */
adminApp.post('/settings/oms-token/test', need('owner'), async (c) => {
  if (!rateLimit(`oms_token_test:${c.get('user').workspace_id}`, 20, 600_000).ok) return c.json({ ok: false, error: 'تجارب كتير ورا بعض، استنى شوي' }, 429);
  const b = await c.req.json().catch(() => ({})) as { token?: unknown; country?: unknown; store?: unknown };
  const sid = countryOf(c, b.store, b.country);
  if (!sid) return c.json({ ok: false, error: 'المتجر غير موجود' });
  const cc = storeCountry(sid);
  const typed = typeof b.token === 'string' ? b.token.trim() : '';
  if (typed && omsTokenProblem(typed)) return c.json({ ok: false, error: omsTokenProblem(typed) });
  const token = typed || omsToken(sid).token;
  if (!token) return c.json({ ok: false, error: 'ما في توكن لنجرّبه' });
  const r = await pingOms(token);
  if (!r.ok) return c.json(r);
  // Which country's products this token lists, said plainly when it is not this one.
  const seen = await tokenCountries(token);
  if (seen && seen.length && !seen.includes(cc)) return c.json({ ok: false, error: `التوكن شغّال بس منتجاته من ${seen.map(countryName).join(' و')} مش ${countryName(cc)}` });
  return c.json(r);
});

/** «أضف بلد»: the country, chosen by the owner, and its token, checked with the OMS before anything is kept. */
adminApp.post('/countries', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { country?: unknown; token?: unknown };
  const cc = typeof b.country === 'string' ? b.country.toUpperCase() : '';
  if (!COUNTRIES.some((x) => x.code === cc)) return c.json({ error: 'اختار البلد' }, 400);
  if (countries().includes(cc)) return c.json({ error: 'هالبلد مضاف من قبل' }, 409);
  const token = typeof b.token === 'string' ? b.token.trim() : '';
  const problem = omsTokenProblem(token);
  if (problem) return c.json({ error: problem }, 400);
  const why = await tokenRefusal(cc, token);
  if (why) return c.json({ error: why }, 400);
  addCountry(cc);
  saveOmsToken(cc, token);
  invalidate();
  audit(u.workspace_id, u.email, 'country.add', cc);
  return c.json({ countries: countries().map(tokenView) });
});
adminApp.delete('/countries/:code', need('owner'), (c) => {
  const u = c.get('user');
  const cc = c.req.param('code');
  const problem = removeCountryProblem(cc);
  if (problem) return c.json({ error: problem }, 400);
  clearOmsToken(cc);
  removeCountry(cc);
  invalidate();
  audit(u.workspace_id, u.email, 'country.remove', cc);
  return c.json({ countries: countries().map(tokenView) });
});

/**
 * «متاجر هالبلد بنظام الطلبات»: the OMS's own stores of one country (read with that country's token), each said to be
 * linked here already or not — what «أضف متجر» offers instead of a name typed by hand. `stores: null` when the OMS
 * cannot list them (an older release, or no token yet): the screen then asks for the name as before.
 */
adminApp.get('/oms-stores', need('owner'), async (c) => {
  const cc = c.req.query('country') ?? '';
  if (!isCountry(cc)) return c.json({ error: 'البلد غير موجود' }, 400);
  const list = await tokenStores(omsToken(cc).token);
  if (!list) return c.json({ stores: null });
  const here = storesOf(cc);
  return c.json({
    stores: list.filter((s) => s.country === cc).map((s) => {
      const linked = here.find((x) => x.omsStoreId === s.id);
      return { ...s, linkedTo: linked ? { id: linked.id, name: linked.name } : null };
    }),
  });
});

/**
 * «أضف متجر»: another independent store in a country the install sells in — chosen from the OMS's own stores of that
 * country (`omsStoreId`, its name taken from the OMS) or named by hand, and its own token (a key bound to that store
 * on «توكنات الأنظمة»), checked with the OMS before anything is kept: a token that sees another store, or every store of
 * the country, is refused when a store was chosen.
 */
adminApp.post('/stores', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { country?: unknown; name?: unknown; token?: unknown; omsStoreId?: unknown };
  if (!isCountry(b.country)) return c.json({ error: 'اختار البلد' }, 400);
  const omsStoreId = typeof b.omsStoreId === 'string' && b.omsStoreId ? b.omsStoreId.slice(0, 64) : null;
  if (omsStoreId && storesOf(b.country).some((s) => s.omsStoreId === omsStoreId)) return c.json({ error: 'هالمتجر مضاف من قبل' }, 409);
  let chosen: OmsStore | null = null;
  if (omsStoreId) {
    // Its name comes from the OMS's list (read with the country's token), unless the owner typed one.
    chosen = (await tokenStores(omsToken(b.country).token))?.find((s) => s.id === omsStoreId && s.country === b.country) ?? null;
  }
  const typedName = typeof b.name === 'string' && b.name.trim() ? b.name : chosen?.name;
  const nameProblem = storeNameProblem(typedName);
  if (nameProblem) return c.json({ error: nameProblem }, 400);
  const name = String(typedName).trim().slice(0, 40);
  if (storesOf(b.country).some((s) => s.name === name)) return c.json({ error: 'في متجر بهالاسم بهالبلد' }, 409);
  const token = typeof b.token === 'string' ? b.token.trim() : '';
  const problem = omsTokenProblem(token);
  if (problem) return c.json({ error: problem }, 400);
  // Checked as the token of a new store of that country (`tokenRefusal` reads the country from the id it is given).
  const why = await tokenRefusal(b.country, token).then((w) => w || (allStores().some((s) => omsToken(s.id).token === token) ? 'هالتوكن محفوظ لمتجر تاني: كل متجر بدّه توكن خاص فيه' : ''));
  if (why) return c.json({ error: why }, 400);
  if (omsStoreId) {
    // The token must be that store's own key: it sees that one store and no other.
    const seen = await tokenStores(token);
    if (seen && !(seen.length === 1 && seen[0].id === omsStoreId)) {
      return c.json({ error: seen.length > 1
        ? `هالتوكن بيشوف ${seen.length} متاجر: اعمل توكن من «توكنات الأنظمة» واختار «المتجر: ${chosen?.name ?? name}» حتى يكون مستقل`
        : `هالتوكن لمتجر تاني («${seen[0]?.name ?? '؟'}»): اعمل توكن لـ«${chosen?.name ?? name}»` }, 400);
    }
  }
  const s = addStore(b.country, name, omsStoreId);
  saveOmsToken(s.id, token);
  invalidate();
  audit(u.workspace_id, u.email, 'store.add', s.id, { country: s.country, name });
  return c.json({ store: s, countries: countries().map(tokenView) });
});
adminApp.patch('/stores/:id', need('owner'), async (c) => {
  const u = c.get('user');
  const s = storeById(c.req.param('id'));
  if (!s) return c.json({ error: 'المتجر غير موجود' }, 404);
  const b = await c.req.json().catch(() => ({})) as { name?: unknown };
  const problem = storeNameProblem(b.name);
  if (problem) return c.json({ error: problem }, 400);
  renameStore(s.id, String(b.name).trim());
  audit(u.workspace_id, u.email, 'store.rename', s.id);
  return c.json({ countries: countries().map(tokenView) });
});
adminApp.delete('/stores/:id', need('owner'), (c) => {
  const u = c.get('user');
  const id = c.req.param('id');
  const problem = removeStoreProblem(id);
  if (problem) return c.json({ error: problem }, 400);
  clearOmsToken(id);
  removeStore(id);
  invalidate();
  audit(u.workspace_id, u.email, 'store.remove', id);
  return c.json({ countries: countries().map(tokenView) });
});

// ── team ────────────────────────────────────────────────────────────────
const ROLES = ['viewer', 'editor', 'publisher', 'owner'];
const cleanName = (v: unknown) => String(v ?? '').replace(/[<>]/g, '').trim().slice(0, 60);
const owners = (ws: string) => Number(get(`SELECT COUNT(*) n FROM users WHERE workspace_id=? AND role='owner'`, ws)?.n ?? 0);

adminApp.get('/users', need('owner'), (c) => c.json({ users: all('SELECT id,email,name,role,created_at createdAt,last_seen_at lastSeenAt FROM users WHERE workspace_id=? ORDER BY created_at', c.get('user').workspace_id) }));
adminApp.post('/users', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { email?: string; password?: string; role?: string; name?: string };
  const email = (b.email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: 'بريد غير صالح' }, 400);
  if ((b.password ?? '').length < 10) return c.json({ error: 'كلمة المرور 10 أحرف على الأقل' }, 400);
  if (!ROLES.includes(b.role ?? '')) return c.json({ error: 'دور غير صالح' }, 400);
  if (get('SELECT 1 x FROM users WHERE email=?', email)) return c.json({ error: 'البريد مستخدم' }, 409);
  const id = uid(), name = cleanName(b.name);
  run('INSERT INTO users(id,workspace_id,email,pass,role,created_at,name) VALUES(?,?,?,?,?,?,?)', id, u.workspace_id, email, hashPassword(b.password!), b.role, Date.now(), name);
  audit(u.workspace_id, u.email, 'user.create', id, { email, role: b.role });
  return c.json({ id, email, name, role: b.role });
});
/** The owner changes someone's role or name, or sets them a new password (which signs them out everywhere). */
adminApp.patch('/users/:id', need('owner'), async (c) => {
  const u = c.get('user');
  const target = get('SELECT * FROM users WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!target) return c.json({ error: 'المستخدم غير موجود' }, 404);
  const b = await c.req.json().catch(() => ({})) as { role?: string; name?: string; password?: string };
  if (b.role !== undefined) {
    if (!ROLES.includes(b.role)) return c.json({ error: 'دور غير صالح' }, 400);
    if (target.role === 'owner' && b.role !== 'owner' && owners(u.workspace_id) <= 1) return c.json({ error: 'لازم يضل مالك واحد على الأقل' }, 400);
    run('UPDATE users SET role=? WHERE id=?', b.role, target.id);
  }
  if (b.name !== undefined) run('UPDATE users SET name=? WHERE id=?', cleanName(b.name), target.id);
  if (b.password !== undefined) {
    if (b.password.length < 10) return c.json({ error: 'كلمة المرور 10 أحرف على الأقل' }, 400);
    run('UPDATE users SET pass=? WHERE id=?', hashPassword(b.password), target.id);
    if (target.id !== u.id) run('DELETE FROM sessions WHERE user_id=?', target.id);
  }
  audit(u.workspace_id, u.email, 'user.update', target.id, { role: b.role, name: b.name !== undefined, password: b.password !== undefined });
  return c.json({ ok: true });
});
adminApp.delete('/users/:id', need('owner'), (c) => {
  const u = c.get('user');
  if (c.req.param('id') === u.id) return c.json({ error: 'لا يمكنك حذف حسابك' }, 400);
  const r = run('DELETE FROM users WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!r.changes) return c.json({ error: 'المستخدم غير موجود' }, 404);
  audit(u.workspace_id, u.email, 'user.delete', c.req.param('id'));
  return c.json({ ok: true });
});

// ── my account ──────────────────────────────────────────────────────────
const PREF_KEYS: Record<string, RegExp> = { accent: /^#[0-9a-f]{6}$/i, mode: /^(light|dark|auto)$/, header: /^(dark|light|brand)$/, font: /^[a-z]{2,12}$/, size: /^(s|m|l)$/, radius: /^(soft|round|sharp)$/, preset: /^[a-z-]{1,24}$/ };
adminApp.put('/me', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { name?: string; prefs?: Record<string, unknown> };
  if (b.name !== undefined) run('UPDATE users SET name=? WHERE id=?', cleanName(b.name), u.id);
  if (b.prefs && typeof b.prefs === 'object') {
    const prefs: Record<string, string> = {};
    for (const [k, re] of Object.entries(PREF_KEYS)) { const v = b.prefs[k]; if (typeof v === 'string' && re.test(v)) prefs[k] = v; }
    run('UPDATE users SET prefs=? WHERE id=?', JSON.stringify(prefs), u.id);
  }
  return c.json(meOf(get('SELECT * FROM users WHERE id=?', u.id)!));
});
adminApp.put('/me/password', async (c) => {
  const u = c.get('user');
  const rl = rateLimit(`pw:${u.id}`, 10, 600_000);
  if (!rl.ok) return c.json({ error: 'محاولات كثيرة، انتظر قليلًا' }, 429);
  const b = await c.req.json().catch(() => ({})) as { current?: string; next?: string };
  if (!verifyPassword(b.current ?? '', u.pass)) return c.json({ error: 'كلمة المرور الحالية غير صحيحة' }, 400);
  if ((b.next ?? '').length < 10) return c.json({ error: 'كلمة المرور 10 أحرف على الأقل' }, 400);
  run('UPDATE users SET pass=? WHERE id=?', hashPassword(b.next!), u.id);
  // Every other device signs in again; this one stays.
  const token = getCookie(c, COOKIE);
  run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', u.id, sha256(token ?? ''));
  audit(u.workspace_id, u.email, 'user.password');
  return c.json({ ok: true });
});

// ── media ───────────────────────────────────────────────────────────────
const MAGIC: [string, number[]][] = [['jpg', [0xff, 0xd8, 0xff]], ['png', [0x89, 0x50, 0x4e, 0x47]], ['gif', [0x47, 0x49, 0x46]], ['webp', [0x52, 0x49, 0x46, 0x46]]];
adminApp.post('/media', need('editor'), async (c) => {
  const body = await c.req.parseBody();
  const f = body.file;
  if (!(f instanceof File)) return c.json({ error: 'اختر ملفًا' }, 400);
  if (f.size > 12 * 1024 * 1024) return c.json({ error: 'حجم الصورة أكبر من 12 ميغابايت' }, 413); // phone photos; it leaves here under 50KB
  const buf = Buffer.from(await f.arrayBuffer());
  const kind = MAGIC.find(([, sig]) => sig.every((b, i) => buf[i] === b));
  if (!kind || (kind[0] === 'webp' && buf.subarray(8, 12).toString() !== 'WEBP')) return c.json({ error: 'الصيغ المقبولة: JPG, PNG, WebP, GIF' }, 400);
  let out: Awaited<ReturnType<typeof toWebp>>;
  try { out = await toWebp(buf); } catch { return c.json({ error: 'تعذر قراءة الصورة، جرّب ملفًا آخر' }, 400); }
  const u = c.get('user'), url = storeMedia(out.data);
  // The upload itself is kept as the original: every width a page serves is made from it, never from the light copy.
  keepOriginal(url, buf, kind[0]);
  run('INSERT INTO media(id,workspace_id,url,name,width,height,bytes,original_bytes,by_email,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', uid(), u.workspace_id, url, f.name.slice(0, 120), out.width, out.height, out.data.length, buf.length, u.email, Date.now());
  return c.json({ url, bytes: out.data.length, originalBytes: buf.length, width: out.width, height: out.height });
});
/**
 * «صور بحاجة لأصل»: pictures uploaded before originals were kept — their widths are made from the light copy, so they
 * cannot be sharper than it. Each with the pages that show it; the owner uploads the original and it is made again.
 */
adminApp.get('/media/needs-original', need('editor'), (c) => {
  const ws = c.get('user').workspace_id;
  const pages = all('SELECT id, name, slug, draft, live FROM pages WHERE workspace_id=?', ws);
  const rows = all(`SELECT src, width FROM image_cache WHERE no_original=1 AND status='done' AND src LIKE '/m/%'`)
    .map((r) => ({ src: String(r.src), width: Number(r.width ?? 0), pages: pages.filter((p) => String(p.draft).includes(r.src) || String(p.live ?? '').includes(r.src)).map((p) => ({ id: p.id, name: p.name, slug: p.slug })) }))
    .filter((r) => r.pages.length > 0);
  const named = new Map(all('SELECT url, name FROM media WHERE workspace_id=?', ws).map((m) => [String(m.url), String(m.name)]));
  return c.json({ images: rows.map((r) => ({ ...r, name: named.get(r.src) ?? '' })) });
});
/** The original of a picture «بحاجة لأصل»: kept, and every width made again from it (the page keeps the same address). */
adminApp.post('/media/original', need('editor'), async (c) => {
  const body = await c.req.parseBody();
  const f = body.file, src = String(body.src ?? '');
  if (!(f instanceof File)) return c.json({ error: 'اختر ملفًا' }, 400);
  if (!/^\/m\/[\w-]+\.(?:png|jpe?g|gif|webp)$/.test(src) || !get('SELECT 1 x FROM image_cache WHERE src=?', src)) return c.json({ error: 'الصورة غير موجودة' }, 404);
  if (f.size > 12 * 1024 * 1024) return c.json({ error: 'حجم الصورة أكبر من 12 ميغابايت' }, 413);
  const buf = Buffer.from(await f.arrayBuffer());
  const kind = MAGIC.find(([, sig]) => sig.every((b, i) => buf[i] === b));
  if (!kind || (kind[0] === 'webp' && buf.subarray(8, 12).toString() !== 'WEBP')) return c.json({ error: 'الصيغ المقبولة: JPG, PNG, WebP, GIF' }, 400);
  try { await toWebp(buf, 64, 1e9); } catch { return c.json({ error: 'تعذر قراءة الصورة، جرّب ملفًا آخر' }, 400); }
  keepOriginal(src, buf, kind[0], true);
  run(`UPDATE image_cache SET status='pending', attempts=0, next_at=0, no_original=0 WHERE src=?`, src);
  await compressNow(`<img src="${src}">`).catch(() => {}); // this picture, now, from its original
  purgePage();
  audit(c.get('user').workspace_id, c.get('user').email, 'media.original', src);
  return c.json({ ok: true });
});
// ?product=<id> and ?kind=product|review|none narrow the list («مكتبة الصور» filters); without them, every image as before.
adminApp.get('/media', (c) => {
  const product = c.req.query('product'), kind = c.req.query('kind');
  const where = [...(product ? ['product_id=?'] : []), ...(kind === 'none' ? ['product_id IS NULL'] : isKind(kind) ? ['kind=?'] : [])];
  const args = [...(product ? [product] : []), ...(isKind(kind) ? [kind] : [])];
  return c.json({ media: all(`SELECT id,url,name,width,height,bytes,original_bytes,created_at,product_id,kind,caption FROM media WHERE workspace_id=?${where.map((w) => ` AND ${w}`).join('')} ORDER BY created_at DESC LIMIT 300`, c.get('user').workspace_id, ...args) });
});
// The assistant's tag on an image: ONE product, a kind, a short caption it may say with it. productId null: untagged again.
const mediaTag = z.object({
  productId: z.string().trim().min(1).max(64).nullable(),
  kind: z.enum(MEDIA_KINDS).optional(),
  caption: z.string().trim().max(CAPTION_MAX, `التعليق حتى ${CAPTION_MAX} حرف`).optional(),
});
adminApp.patch('/media/:id', need('editor'), async (c) => {
  const p = mediaTag.safeParse(await c.req.json().catch(() => null));
  if (!p.success) return c.json({ error: p.error.issues[0].message }, 400);
  const u = c.get('user'), { productId, kind, caption } = p.data;
  const r = run('UPDATE media SET product_id=?, kind=?, caption=COALESCE(?,caption) WHERE id=? AND workspace_id=?',
    productId, productId ? (kind ?? 'product') : null, caption ?? null, c.req.param('id'), u.workspace_id);
  if (!r.changes) return c.json({ error: 'الصورة غير موجودة' }, 404);
  audit(u.workspace_id, u.email, 'media.tag', c.req.param('id'), { productId, kind: productId ? (kind ?? 'product') : null });
  return c.json({ media: get('SELECT id,url,name,width,height,bytes,original_bytes,created_at,product_id,kind,caption FROM media WHERE id=?', c.req.param('id')) });
});
// Only the library entry goes: a live page may still show this file.
adminApp.delete('/media/:id', need('editor'), (c) => {
  const r = run('DELETE FROM media WHERE id=? AND workspace_id=?', c.req.param('id'), c.get('user').workspace_id);
  return r.changes ? c.json({ ok: true }) : c.json({ error: 'الصورة غير موجودة' }, 404);
});

// ── custom code: runs in every visitor's browser, so only the owner holds it ──
const CODE_MAX = 20_000;
const codeVersions = (ws: string, scope: string) => all('SELECT id,by_email,created_at,length(head)+length(foot) size FROM code_versions WHERE workspace_id=? AND scope=? ORDER BY created_at DESC, rowid DESC LIMIT 50', ws, scope);
function readCode(ws: string, scope: string): { head: string; foot: string } | null {
  if (scope === 'store') { const w = get('SELECT code_head head, code_foot foot FROM workspaces WHERE id=?', ws)!; return { head: w.head, foot: w.foot }; }
  const p = get('SELECT custom_code FROM pages WHERE id=? AND workspace_id=?', scope, ws);
  return p ? { head: '', foot: p.custom_code } : null;
}
function writeCode(ws: string, scope: string, head: string, foot: string, by: string) {
  tx(() => {
    if (scope === 'store') run('UPDATE workspaces SET code_head=?, code_foot=? WHERE id=?', head, foot, ws);
    else run('UPDATE pages SET custom_code=? WHERE id=?', foot, scope);
    run('INSERT INTO code_versions(id,workspace_id,scope,head,foot,by_email,created_at) VALUES(?,?,?,?,?,?,?)', uid(), ws, scope, head, foot, by, Date.now());
    run('DELETE FROM code_versions WHERE workspace_id=? AND scope=? AND id NOT IN (SELECT id FROM code_versions WHERE workspace_id=? AND scope=? ORDER BY created_at DESC, rowid DESC LIMIT 50)', ws, scope, ws, scope);
    audit(ws, by, 'code.save', scope, { head: head.length, foot: foot.length });
  });
  if (scope === 'store') purgePage(); else purgePage(scope);
}
adminApp.get('/code', need('owner'), (c) => {
  const ws = c.get('user').workspace_id, scope = c.req.query('scope') ?? 'store', code = readCode(ws, scope);
  return code ? c.json({ ...code, versions: codeVersions(ws, scope) }) : c.json({ error: 'الصفحة غير موجودة' }, 404);
});
adminApp.put('/code', need('owner'), async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { scope?: string; head?: unknown; foot?: unknown };
  const scope = b.scope ?? 'store', head = scope === 'store' ? String(b.head ?? '') : '', foot = String(b.foot ?? '');
  if (head.length > CODE_MAX || foot.length > CODE_MAX) return c.json({ error: `الكود أطول من ${CODE_MAX} حرف` }, 400);
  const was = readCode(u.workspace_id, scope);
  if (!was) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  if (was.head !== head || was.foot !== foot) writeCode(u.workspace_id, scope, head, foot, u.email);
  return c.json({ head, foot, versions: codeVersions(u.workspace_id, scope) });
});
adminApp.post('/code/versions/:id/restore', need('owner'), (c) => {
  const u = c.get('user');
  const v = get('SELECT * FROM code_versions WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!v) return c.json({ error: 'النسخة غير موجودة' }, 404);
  writeCode(u.workspace_id, v.scope, v.head, v.foot, u.email);
  return c.json({ head: v.head, foot: v.foot, versions: codeVersions(u.workspace_id, v.scope) });
});

// ── abandoned orders: fifteen quiet minutes first, so nobody phones a customer who is still typing ──
adminApp.get('/leads', (c) => c.json({ leads: all(`SELECT l.*, p.name page FROM leads l JOIN pages p ON p.id=l.page_id WHERE l.workspace_id=? AND p.store_id=? AND l.status<>'closed' AND l.updated_at<? ORDER BY l.status DESC, l.updated_at DESC LIMIT 300`, c.get('user').workspace_id, hereStore(c), Date.now() - leadQuietMs()).map((l) => ({ id: l.id, page: l.page, name: decrypt(l.name_enc), phone: decrypt(l.phone_enc), city: l.city, status: l.status, at: l.updated_at, inOms: !!l.oms_synced_at && !l.oms_error, omsError: l.oms_error ?? '' })) }));
adminApp.patch('/leads/:id', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { status?: string };
  if (!['new', 'contacted', 'closed'].includes(b.status ?? '')) return c.json({ error: 'قيمة غير صالحة' }, 400);
  const r = run('UPDATE leads SET status=? WHERE id=? AND workspace_id=?', b.status, c.req.param('id'), u.workspace_id);
  if (!r.changes) return c.json({ error: 'غير موجود' }, 404);
  audit(u.workspace_id, u.email, 'lead.status', c.req.param('id'), { status: b.status });
  return c.json({ ok: true });
});

// ── orders as this system saw them, with the ad parameters saved beside each one ──
adminApp.get('/orders', (c) => {
  const ws = c.get('user').workspace_id, cc = hereStore(c);
  const orders = all(`SELECT o.id,o.order_number,o.status,o.oms_state,o.total,o.currency,o.country,o.variant,o.attempts,o.last_error,o.visitor,o.attribution,o.created_at,o.page_id,p.name page,p.slug FROM orders o JOIN pages p ON p.id=o.page_id WHERE o.workspace_id=? AND p.store_id=? ORDER BY o.created_at DESC LIMIT 500`, ws, cc)
    .map((o) => ({ ...o, attribution: JSON.parse(o.attribution ?? '{}'), visitor: JSON.parse(o.visitor ?? '{}') }));
  const held = all(`SELECT h.*, p.name page FROM held_orders h JOIN pages p ON p.id=h.page_id WHERE h.workspace_id=? AND p.store_id=? ORDER BY h.created_at DESC LIMIT 200`, ws, cc).map((h) => {
    const i = JSON.parse(decrypt(h.payload));
    return { id: h.id, kind: h.kind, page: h.page, name: i.full_name, phone: i.phone, city: i.city, offerId: i.offerId, at: h.created_at };
  });
  return c.json({ orders, held });
});
/**
 * The ad each recent order came from, for a backfill into the OMS by hand (contract §4): orders sent before the OMS
 * kept attribution reached it with no ad. The OMS has no door to change an order's attribution, so this only LISTS
 * them. Owner only; no name, phone, address or cookie value — the click ids are said present or absent.
 */
adminApp.get('/orders/attribution', need('owner'), (c) => {
  const days = Math.min(30, Math.max(1, Number(c.req.query('days')) || 7));
  const rows = all(`SELECT o.order_number, o.created_at, o.attribution, o.match, o.event_id, p.slug FROM orders o JOIN pages p ON p.id=o.page_id
    WHERE o.workspace_id=? AND p.store_id=? AND o.status='sent' AND o.order_number IS NOT NULL AND o.created_at>=? ORDER BY o.created_at`, c.get('user').workspace_id, hereStore(c), Date.now() - days * 864e5)
    .map((o) => {
      const a = JSON.parse(o.attribution ?? '{}') as Record<string, string>;
      const m = JSON.parse(o.match ?? '{}') as { ua?: string };
      const source = (a.utm_source ?? '').trim().toLowerCase();
      return {
        orderNumber: o.order_number, createdAt: new Date(o.created_at).toISOString(), page: o.slug,
        adSourceType: a.fbclid || ['facebook', 'fb', 'instagram', 'ig', 'meta'].includes(source) ? 'meta' : '',
        adId: a.utm_content ?? '', metaCampaignId: a.utm_campaign ?? '', adsetId: a.utm_term ?? '', campaignCode: a.c ?? '',
        hasFbc: !!a.fbc, hasFbp: !!a.fbp, hasUserAgent: !!m.ua, eventId: o.event_id ?? `${o.order_number}:Purchase`,
      };
    })
    .filter((r) => r.adId || r.metaCampaignId || r.adsetId || r.adSourceType || r.hasFbc || r.hasFbp);
  if (c.req.query('format') !== 'csv') return c.json({ days, orders: rows });
  const cols = Object.keys(rows[0] ?? { orderNumber: '' }) as (keyof (typeof rows)[number])[];
  // A utm value is whatever a visitor's link said: one starting like a formula is kept as text in a spreadsheet.
  const cell = (v: unknown) => { const s = /^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header('Content-Disposition', `attachment; filename="attribution-${days}d.csv"`);
  return c.body([cols.join(','), ...rows.map((r) => cols.map((k) => cell(r[k])).join(','))].join('\n'));
});
adminApp.post('/held/:id/release', need('editor'), async (c) => {
  const u = c.get('user');
  const h = get('SELECT * FROM held_orders WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!h) return c.json({ error: 'الطلب غير موجود' }, 404);
  if (h.kind === 'test') return c.json({ error: 'الطلب التجريبي لا يُرسل لفريق التأكيد' }, 400);
  const r = await releaseHeld(h);
  if (r.kind === 'rejected') return c.json(r.body, r.status as 400);
  audit(u.workspace_id, u.email, 'held.release', h.id);
  return c.json({ ok: true });
});
adminApp.delete('/held/:id', need('editor'), (c) => {
  const u = c.get('user');
  const r = run('DELETE FROM held_orders WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!r.changes) return c.json({ error: 'الطلب غير موجود' }, 404);
  audit(u.workspace_id, u.email, 'held.delete', c.req.param('id'));
  return c.json({ ok: true });
});

export { STRUCTURES, pageCache };
