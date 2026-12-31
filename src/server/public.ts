import { Hono, type Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { audit, get, all, bumpDims, bumpStats, bumpSource, rateLimit, run, today, uid, type Dims, type Row } from './db.ts';
import { countryOf, parseUa } from './visitor.ts';
import { notifyOrder } from './telegram.ts';
import { config, primaryHost } from './config.ts';
import { checkPreview, encrypt, hmac, safeEqual, sha256 } from './secrets.ts';
import { omsFor, OmsDown, OmsRejected, showsHidden, type Oms } from './oms.ts';
import { storeOfPage } from './stores.ts';
import { allStores } from './stores.ts';
import { handleOmsEvent, pageCache, parseStored, pixelsForPage, placeOrder } from './services.ts';
import { localizeImages } from './images.ts';
import { subsetFontsIn } from './fonts-subset.ts';
import { renderPage } from './render/page.ts';
import { isValidPhone, phoneError, phoneForMatching } from '../shared/phone-rules.ts';
import type { PageContent } from '../shared/sections.ts';
import { escapeHtml } from '../shared/rich-text.ts';
import { chatEnabled, continueChat, openChat, preChatEnabled, sessionFor } from './chat.ts';
import { raddOn } from './radd-settings.ts';
import { cartBecameOrder } from './carts.ts';
import { omsAttribution } from '../shared/attribution.ts';
import { omsStatusMoment } from '../shared/pixel-scope.ts';
import { enqueueCustom } from './custom-conversions.ts';
import { statusSecret } from './status-secret.ts';
import { comboById, piecesOf, unitsCountError, variantsOf } from '../shared/variants.ts';
import { recordBrowserFires, sendFunnel } from './capi.ts';
import { fbcOf } from './capi-outcome.ts';
import { cleanFunnelData, FUNNEL_EVENTS, FX_ID, type FunnelData, type FunnelEvent } from '../shared/funnel.ts';

export const manifest: Record<string, string> = existsSync('dist/public/manifest.json') ? JSON.parse(readFileSync('dist/public/manifest.json', 'utf8')) : { lp: 'missing.js', preview: 'missing.js' };

const PIXEL_SCRIPT = 'https://connect.facebook.net https://analytics.tiktok.com https://sc-static.net https://www.googletagmanager.com';
const PIXEL_CONNECT = 'https://www.facebook.com https://connect.facebook.net https://analytics.tiktok.com https://*.tiktok.com https://tr.snapchat.com https://*.snapchat.com https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com';
export const SELLING_CSP = [
  `default-src 'self'`, `script-src 'self' ${PIXEL_SCRIPT}`, `connect-src 'self' ${PIXEL_CONNECT}`,
  `img-src 'self' data: https:${config.production ? '' : ' http:'}`, `style-src 'self' 'unsafe-inline'`, `font-src 'self'`,
  `frame-src https://www.facebook.com https://td.doubleclick.net https://www.googletagmanager.com https://www.youtube-nocookie.com https://player.vimeo.com`, `media-src 'self' https:`,
  `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`,
].join('; ');

// Only a page carrying the owner's own snippets gets this looser policy; every other page keeps the strict one.
export const CUSTOM_CODE_CSP = [
  `default-src 'self'`, `script-src 'self' 'unsafe-inline' https:`, `connect-src 'self' https:`,
  `img-src 'self' data: https:${config.production ? '' : ' http:'}`, `style-src 'self' 'unsafe-inline' https:`, `font-src 'self' data: https:`,
  `frame-src https:`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`,
].join('; ');

export function customCodeFor(page: Row): { head: string; foot: string } {
  const w = get('SELECT code_head, code_foot FROM workspaces WHERE id=?', page.workspace_id)!;
  return { head: w.code_head, foot: `${w.code_foot}${page.custom_code ?? ''}` };
}

/** The public page as visitors get it: compressed pictures and fonts cut to the page's letters. */
export async function finishPublic(html: string): Promise<string> {
  const withImages = localizeImages(html);
  try { return await subsetFontsIn(withImages); } catch { return withImages; }
}

export function clientIp(c: Context): string {
  if (config.trustProxy) {
    const xff = (c.req.header('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const ip = xff[xff.length - config.trustProxyHops];
    if (ip) return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
    return 'local';
  }
  try { return getConnInfo(c).remote.address ?? 'local'; } catch { return 'local'; }
}

export function visitorDims(ip: string, ua: string): Dims {
  const v = parseUa(ua);
  return { country: countryOf(ip), device: v.device, os: v.os, app: v.app };
}
const orderValue = (r: any) => Number(r?.total ?? r?.value ?? 0) || 0;

const BOT = /bot|crawl|spider|facebookexternalhit|whatsapp|preview|slurp|headless/i;
const isBot = (ua: string) => !ua || BOT.test(ua);
function deviceClass(ua: string): string | null {
  if (isBot(ua)) return null;
  if (/ipad|tablet/i.test(ua)) return 'tablet';
  return /mobi|android|iphone/i.test(ua) ? 'mobile' : 'desktop';
}

export function sameOrigin(c: Context): boolean {
  const origin = c.req.header('origin');
  if (!origin) return true;
  try { return new URL(origin).host === c.req.header('host'); } catch { return false; }
}

function limited(c: Context, retryAfter: number) {
  c.header('Retry-After', String(retryAfter));
  return c.json({ error: `محاولات كثيرة جدًا. أعد المحاولة بعد ${retryAfter} ثانية` }, 429);
}

export interface PageData { catalog: Row[]; brand: RenderBrand }
interface RenderBrand { name: string; logo: string; phone: string; whatsapp: string; messenger: string; consentRequired: boolean }

export const workspaceSettings = (workspaceId: string): Record<string, any> => JSON.parse(get('SELECT settings FROM workspaces WHERE id=?', workspaceId)?.settings ?? '{}');

export function brandOf(workspaceId: string): RenderBrand {
  const s = workspaceSettings(workspaceId);
  return { name: s.name ?? '', logo: s.logo ?? '', phone: s.phone ?? '', whatsapp: s.whatsapp ?? '', messenger: s.messenger ?? '', consentRequired: !!s.consentRequired };
}

export function catalogFor(workspaceId: string, exceptId: string) {
  return all(`SELECT id,slug,name,live FROM pages WHERE workspace_id=? AND status='published' AND id<>? ORDER BY published_at DESC LIMIT 60`, workspaceId, exceptId).map((p) => {
    const live = JSON.parse(p.live ?? '{}'), secs: any[] = live.sections ?? [];
    // A clothes page opens on its rail, not a hero: its first photographed piece, or the share picture.
    const hero = secs.find((s) => s.type === 'hero');
    const image = hero ? hero.image ?? '' : secs.find((s) => s.type === 'rail')?.items?.find((x: any) => x.image)?.image || live.seo?.image || '';
    return { slug: p.slug as string, name: p.name as string, image: String(image) };
  });
}

const notAvailable = (msg: string) => `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>غير متاح</title><body style="font-family:system-ui,Tahoma;display:grid;place-items:center;min-height:90vh;color:#475467;text-align:center;padding:24px"><p>${escapeHtml(msg)}</p></body></html>`;

function chooseVariant(c: Context, page: Row): { variant: 'a' | 'b'; content: PageContent; expId: string | null } {
  const base = parseStored(page.live);
  const exp = get(`SELECT * FROM experiments WHERE page_id=? AND status='running'`, page.id);
  if (!exp || isBot(c.req.header('user-agent') ?? '')) return { variant: 'a', content: base, expId: null };
  const name = `lpx_${page.id.slice(0, 8)}`;
  const cookie = (c.req.header('cookie') ?? '').split('; ').find((x) => x.startsWith(`${name}=`))?.split('=')[1];
  const variant: 'a' | 'b' = cookie === 'a' || cookie === 'b' ? cookie : Math.random() * 100 < exp.split ? 'b' : 'a';
  if (cookie !== variant) c.header('Set-Cookie', `${name}=${variant}; Path=/; Max-Age=2592000; SameSite=Lax`, { append: true });
  return { variant, content: variant === 'b' ? parseStored(exp.content) : base, expId: exp.id };
}

/** The live page's HTML before pictures and fonts are swapped: one builder for visitors, publishing and the weight meter. */
export async function buildPublicHtml(page: Row, content: PageContent, canonical = `${config.publicBase}/lp/${page.slug}`, known: { product?: Awaited<ReturnType<Oms['product']>>; customCode?: { head: string; foot: string } } = {}): Promise<string> {
  const product = known.product !== undefined ? known.product : page.product_id ? await pageProduct(page) : null;
  const geo = product ? await omsFor(storeOfPage(page)).geo(product.country).catch(() => null) : null;
  return renderPage({ mode: 'public', page: page as any, variant: 'a', content, product, geo, brand: brandOf(page.workspace_id), catalog: catalogFor(page.workspace_id, page.id), pixels: pixelsForPage(page.workspace_id, page.id, product?.country), canonical, islandSrc: `/a/${manifest.lp}`, customCode: known.customCode ?? customCodeFor(page), attrDays: config.attributionCookieDays, preChat: preChatEnabled(content, page), callNow: raddOn() });
}

async function servePage(c: Context, page: Row, canonical: string) {
  const previewToken = c.req.query('p');
  const isPreview = !!previewToken && checkPreview(page.id, previewToken);
  if (page.status !== 'published' && !isPreview) return c.html(notAvailable('هذه الصفحة غير متاحة حاليًا'), 404);
  const product = page.product_id ? await omsFor(storeOfPage(page)).product(page.product_id, showsHidden(page)) : null;
  if (page.product_id && !product && !isPreview) return c.html(notAvailable('هذا العرض غير متاح مؤقتًا، جرّب بعد قليل'), 503);
  if (product && (product.status !== 'ACTIVE' || !product.storeActive) && !isPreview) return c.html(notAvailable('هذا العرض لم يعد متاحًا'), 410);

  const customCode = isPreview ? { head: '', foot: '' } : customCodeFor(page);
  c.header('Content-Security-Policy', customCode.head || customCode.foot ? CUSTOM_CODE_CSP : SELLING_CSP);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Cache-Control', 'no-cache');

  const ua = c.req.header('user-agent') ?? '';
  if (isPreview) {
    c.header('X-Robots-Tag', 'noindex');
    const geo = product ? await omsFor(storeOfPage(page)).geo(product.country) : null;
    // Same renderer, preview mode: no island, so a preview link can never place a real order or fire a pixel.
    return c.html(renderPage({ mode: 'preview', page: page as any, variant: 'a', content: parseStored(page.draft), product, geo, brand: brandOf(page.workspace_id), catalog: catalogFor(page.workspace_id, page.id), pixels: [], canonical, islandSrc: '' }));
  }

  const { variant, content } = chooseVariant(c, page);
  if (!isBot(ua)) bumpStats(page.id, variant, 'views_server');

  const key = `${page.id}:${variant}:${canonical}`;
  let hit = pageCache.get(key);
  if (!hit || Date.now() - hit.at > 30_000) {
    const html = await finishPublic(await buildPublicHtml(page, content, canonical, { product, customCode }));
    hit = { html, etag: `"${createHash('sha1').update(html).digest('hex').slice(0, 20)}"`, at: Date.now() };
    pageCache.set(key, hit);
  }
  c.header('ETag', hit.etag);
  if (c.req.header('if-none-match') === hit.etag) return c.body(null, 304);
  return c.html(hit.html);
}

const orderBody = z.object({
  full_name: z.string().trim().min(2, 'يرجى إدخال الاسم الكامل.').max(80, 'الاسم طويل جدًا.'),
  phone: z.string().trim().min(6, 'يرجى إدخال رقم هاتف صحيح.').max(25, 'رقم الهاتف طويل جدًا.'),
  alt_phone: z.string().trim().max(25, 'رقم الهاتف طويل جدًا.').default(''),
  address: z.string().trim().min(5, 'يرجى إدخال العنوان بشكل أوضح.').max(200, 'العنوان طويل جدًا.'),
  // Required unless the page asks for the address alone (checked below, against the page).
  city: z.string().trim().max(60).default(''),
  notes: z.string().trim().max(500, 'الملاحظات طويلة جدًا.').default(''),
  offerId: z.string().max(64).default(''),
  website: z.string().max(0),
  ms: z.number().optional(),
  variant: z.enum(['a', 'b']).default('a'),
  // Read, never validated here: a bad tag is dropped by omsAttribution and can never refuse an order.
  attr: z.unknown().optional(),
  // One variant id per piece when the product has sizes or colours; checked below, against the product and offer.
  units: z.unknown().optional(),
  // The conversation this visitor had with the assistant before ordering («عندك سؤال؟»): it goes on about this order.
  chat: z.object({ id: z.string().max(64), token: z.string().max(128) }).optional().catch(undefined),
  // «فتح الكيبورد عند الضغط على اطلب» as this visitor's page ran it (1/0). Kept with the order in Pages only; anything else is unknown.
  af: z.union([z.literal(0), z.literal(1)]).optional().catch(undefined),
});
const IDEM = /^[A-Za-z0-9-]{16,64}$/;
/** Variant ids from the page: strings only, a sane number of them. Null when the shape is wrong. */
function unitIds(v: unknown): string[] | null {
  return Array.isArray(v) && v.length <= 60 && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64 && !x.includes(',')) ? v as string[] : null;
}

/**
 * The page's product with the offers THIS page sells: the OMS's hidden offers only where the page's «إظهار العرض
 * المخفي» is on (oms.ts `showsHidden`). Every route of a page reads it here, so they all check against one list.
 */
export function pageProduct(page: Row) {
  return omsFor(storeOfPage(page)).product(page.product_id, showsHidden(page)).catch(() => null);
}
/** An offer id this page does not sell (a hidden offer on a page without the switch, or a made-up one): refused here, never sent on. */
const OFFER_REFUSED = { error: 'يرجى التأكد من صحة بيانات الطلب.', fieldErrors: { offerId: 'يرجى اختيار أحد العروض.' } };
const sellsOffer = (product: { offers: { id: string }[] }, offerId: string) => !offerId || product.offers.some((o) => o.id === offerId);
/** The offer the OMS put to this order once placed (its receipt's postOrderOffer); one it marks hidden only where the page shows them. */
function proposedOffer(page: Row, receipt: unknown): { id: string } | null {
  const po = (receipt as { postOrderOffer?: { id?: unknown; hidden?: unknown } | null } | null)?.postOrderOffer;
  return po && typeof po.id === 'string' && (po.hidden !== true || showsHidden(page)) ? { id: po.id } : null;
}
/** §5: the upsell takes the offer the OMS proposed for this order, or one this page sells: never a hidden one on a page without the switch. */
function upsellAllowed(page: Row, order: Row, offerId: string, product: Awaited<ReturnType<Oms['product']>>): boolean {
  let receipt: unknown = null;
  try { receipt = JSON.parse(order.receipt ?? 'null'); } catch { /* none kept */ }
  return proposedOffer(page, receipt)?.id === offerId || !!product?.offers.some((o) => o.id === offerId);
}

/** The content of the version a visitor was served: the live page, or B while an experiment runs. */
export function servedContent(page: Row, variant: unknown): PageContent {
  return parseStored(variant === 'b' ? get(`SELECT content FROM experiments WHERE page_id=? AND status='running'`, page.id)?.content ?? page.live : page.live);
}

/** The served version of the page asks for «العنوان» alone, with no city list. */
/** The page's form hides the size and colour choice: the order goes without one (the team asks on the call). */
function variantsHidden(page: Row, variant: 'a' | 'b'): boolean {
  try { return servedContent(page, variant).sections.some((s) => s.type === 'form' && s.variantPicker === 'hidden'); } catch { return false; }
}
function addressOnly(page: Row, variant: 'a' | 'b'): boolean {
  try { return servedContent(page, variant).sections.some((s) => s.type === 'form' && s.cityField === 'address'); } catch { return false; }
}

const arKey = (s: string) => s.normalize('NFKC').replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
/** A city named in a free-text address («عمان، طبربور…») → that region's exact name; '' when none is named. */
export function cityInAddress(address: string, regions: { name: string }[]): string {
  const a = arKey(address);
  let best = '';
  for (const r of regions) { const k = arKey(r.name); if (k.length >= 2 && a.includes(k) && k.length > arKey(best).length) best = r.name; }
  return best;
}

function publishedBySlug(slug: string): Row | undefined {
  return /^[a-z0-9-]{2,60}$/.test(slug) ? get(`SELECT * FROM pages WHERE slug=? AND status='published'`, slug) : undefined;
}

export const publicApp = new Hono();

// Custom domain: root path renders the mapped page, only after verification.
publicApp.use('*', async (c, next) => {
  const host = (c.req.header('host') ?? '').toLowerCase();
  if (host === primaryHost || host.startsWith('localhost') || host.startsWith('127.0.0.1')) return next();
  const path = c.req.path;
  if (path.startsWith('/lp-api/') || path.startsWith('/a/') || path.startsWith('/m/') || path === '/robots.txt' || path === '/sitemap.xml' || path.startsWith('/webhooks/') || path.startsWith('/internal/') || path === '/health') return next();
  const d = get('SELECT * FROM domains WHERE host=? AND verified_at IS NOT NULL', host);
  if (!d) return c.text('Not found', 404);
  if (path !== '/') return c.redirect('/', 308);
  const page = get('SELECT * FROM pages WHERE id=?', d.page_id);
  if (!page) return c.text('Not found', 404);
  return servePage(c, page, `https://${host}/`);
});

publicApp.get('/lp/:slug', async (c) => {
  const slug = c.req.param('slug');
  const page = /^[a-z0-9-]{2,60}$/.test(slug) ? get('SELECT * FROM pages WHERE slug=?', slug) : undefined;
  if (!page) {
    const old = get('SELECT p.slug FROM slug_history h JOIN pages p ON p.id=h.page_id WHERE h.old_slug=?', slug);
    if (old) return c.redirect(`/lp/${old.slug}${new URL(c.req.url).search}`, 308); // keeps ?c= and utm_*
    return c.html(notAvailable('هذه الصفحة غير موجودة'), 404);
  }
  return servePage(c, page, `${config.publicBase}/lp/${page.slug}`);
});

publicApp.post('/lp-api/quote/:slug', async (c) => {
  const rl = rateLimit(`quote:${clientIp(c)}`, 120, 60_000);
  if (!rl.ok) return limited(c, rl.retryAfter);
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const page = publishedBySlug(c.req.param('slug'));
  if (!page?.product_id) return c.json({ error: 'غير متاح' }, 404);
  const b = await c.req.json().catch(() => null) as { offerId?: unknown; city?: unknown; units?: unknown } | null;
  if (!b || typeof b.city !== 'string' || typeof b.offerId !== 'string') return c.json({ error: 'بيانات غير صالحة' }, 400);
  // Sizes and colours: one variant id per piece, priced by the OMS (§3).
  if (b.units !== undefined && !unitIds(b.units)) return c.json({ error: 'بيانات غير صالحة' }, 400);
  // Only an offer this page sells is priced: the OMS would price a hidden one it is sent explicitly.
  const product = await pageProduct(page);
  if (!product) return c.json({ error: 'تعذر حساب المجموع الآن' }, 503);
  if (!sellsOffer(product, b.offerId)) return c.json(OFFER_REFUSED, 400);
  try {
    c.header('Cache-Control', 'no-store');
    return c.json(await omsFor(storeOfPage(page)).quote({ productId: page.product_id, offerId: b.offerId, city: b.city.slice(0, 60), ...(b.units !== undefined ? { units: unitIds(b.units)! } : {}) }));
  } catch (e) {
    if (e instanceof OmsRejected) return c.json(e.body, e.status as 400);
    return c.json({ error: 'تعذر حساب المجموع الآن' }, 503);
  }
});

publicApp.post('/lp-api/order/:slug', async (c) => {
  const ip = clientIp(c);
  const rl = rateLimit(`lp_order:${ip}`, 10, 600_000);
  if (!rl.ok) return limited(c, rl.retryAfter);
  if (Number(c.req.header('content-length') ?? 0) > 10_240) return c.json({ error: 'البيانات كبيرة جدًا' }, 413);
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const page = publishedBySlug(c.req.param('slug'));
  if (!page) return c.json({ error: 'Not found' }, 404);
  if (!page.product_id) return c.json({ error: 'هذه الصفحة لا تقبل الطلبات حاليًا' }, 409);
  const idem = c.req.header('idempotency-key') ?? '';
  if (!IDEM.test(idem)) return c.json({ error: 'بيانات غير صالحة' }, 400);

  const raw = await c.req.json().catch(() => null);
  if (!raw) return c.json({ error: 'بيانات غير صالحة' }, 400);
  const parsed = orderBody.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) { const k = String(i.path[0]); if (!fieldErrors[k] && /[؀-ۿ]/.test(i.message)) fieldErrors[k] = i.message; }
    return c.json({ error: 'يرجى التأكد من صحة بيانات الطلب.', fieldErrors }, 400);
  }
  const v = parsed.data;
  // A bot fills the form in under a second; a person cannot.
  if (typeof v.ms === 'number' && v.ms < 1200) return c.json({ error: 'تعذر إرسال الطلب، حاول مرة أخرى' }, 400);

  const product = await omsFor(storeOfPage(page)).product(page.product_id, showsHidden(page));
  if (!product) return c.json({ error: 'هذا المنتج غير متاح للطلب حاليًا' }, 409);
  if (product.status !== 'ACTIVE' || !product.storeActive) return c.json({ error: 'هذا العرض لم يعد متاحًا' }, 409);
  // An offer this page does not sell never reaches the OMS, which takes a hidden offer it is sent explicitly.
  if (!sellsOffer(product, v.offerId)) return c.json(OFFER_REFUSED, 400);
  if (!isValidPhone(v.phone, product.country)) return c.json({ error: 'يرجى التأكد من صحة بيانات الطلب.', fieldErrors: { phone: phoneError(product.country) } }, 400);
  if (addressOnly(page, v.variant)) {
    // No city list on this page: a city the address names goes along; otherwise the OMS takes it without one.
    if (!v.city) v.city = cityInAddress(v.address, (await omsFor(storeOfPage(page)).geo(product.country).catch(() => null))?.regions ?? []);
  } else if (v.city.length < 2) return c.json({ error: 'يرجى التأكد من صحة بيانات الطلب.', fieldErrors: { city: 'يرجى اختيار المدينة.' } }, 400);
  // Sizes and colours: a choice for every piece of the offer, whatever the page's script did (§4). Whether each
  // one is still sold and in stock is the OMS's answer, forwarded as it gives it.
  const vr = variantsHidden(page, v.variant) ? null : variantsOf(product);
  let units: { variantId: string }[] | undefined;
  if (vr) {
    const live = product.offers.filter((o) => !o.endsAt || Date.parse(o.endsAt) > Date.now());
    const offer = live.find((o) => o.id === v.offerId);
    // An unknown offer is the OMS's to refuse; with no offers at all the order is one piece.
    const ids = unitIds(v.units);
    if (offer || !live.length) {
      const bad = unitsCountError(vr, ids, piecesOf(offer));
      if (bad) return c.json(bad, 400);
    }
    if (ids) units = ids.map((variantId) => ({ variantId }));
  }

  // The ad this visit came from (the island's zp_attr cookie, or this visit's tags), shaped for the OMS.
  const attribution = omsAttribution(v.attr, `${config.publicBase}/lp/${page.slug}`);
  const ua = c.req.header('user-agent') ?? '';
  const settings = workspaceSettings(page.workspace_id);
  const matchPhone = phoneForMatching(v.phone, product.country);
  const dedupeHours = typeof settings.duplicateHours === 'number' ? settings.duplicateHours : 24;
  const result = await placeOrder({
    page, variant: v.variant, idem: `lp:${page.id}:${idem}`, country: product.country,
    test: ((settings.testPhones ?? []) as string[]).includes(matchPhone.slice(-9)),
    dedupe: sha256(`${page.workspace_id}:${page.product_id}:${matchPhone}`), dedupeWindowMs: dedupeHours * 3600_000,
    input: {
      productId: page.product_id, offerId: v.offerId, landingPageId: page.id, full_name: v.full_name, phone: v.phone,
      alt_phone: v.alt_phone || undefined, address: v.address, city: v.city, notes: v.notes || undefined,
      campaign: attribution.c, deviceClass: deviceClass(ua), attribution,
      ...(units ? { units } : {}),
    },
    match: { phone: v.phone, city: v.city, country: product.country, ip, ua, name: v.full_name, fbp: attribution.fbp, fbc: fbcOf(attribution), ttclid: attribution.ttclid, ttp: attribution.ttp, sccid: attribution.sccid, scid: attribution.scid, ga: attribution.ga },
    source: attribution.utm_source ?? '',
  });
  if (result.kind === 'sent' || result.kind === 'queued') {
    const vd = visitorDims(ip, ua);
    // A second press with the same key answers with the same order; it is counted and announced once.
    const first = run('UPDATE orders SET visitor=?, autofocus=? WHERE idem=? AND visitor IS NULL', JSON.stringify(vd), v.af ?? null, `lp:${page.id}:${idem}`).changes > 0;
    if (first) {
      bumpDims(page.id, v.af === undefined ? vd : { ...vd, af: v.af ? 'on' : 'off' }, 'orders', result.kind === 'sent' ? orderValue(result.receipt) : 0);
      const offer = product.offers.find((o) => o.id === v.offerId);
      notifyOrder(page.workspace_id, storeOfPage(page), {
        orderNumber: result.kind === 'sent' ? result.receipt.orderNumber : undefined, queued: result.kind === 'queued',
        product: product.name, offer: vr && units && offer ? `${offer.name} (${units.map((u) => comboById(vr, u.variantId)?.label ?? '؟').join('، ')})` : offer?.name, quantity: offer ? piecesOf(offer) : undefined, at: Date.now(), total: result.kind === 'sent' ? orderValue(result.receipt) : offer?.price, currency: result.kind === 'sent' ? (result.receipt as any).currency ?? product.currency : product.currency,
        name: v.full_name, phone: v.phone, city: v.city, address: v.address, notes: v.notes || undefined, page: page.name,
        source: attribution.utm_source, campaign: attribution.utm_campaign ?? attribution.c, country: vd.country, device: vd.device, app: vd.app,
      });
    }
  }
  // It became an order, so nobody should chase it as abandoned.
  if (result.kind === 'sent' || result.kind === 'queued' || result.kind === 'held') cartBecameOrder(page.id, idem, sha256(matchPhone), result.kind === 'sent' ? result.receipt.orderNumber : null);
  if (result.kind === 'sent') {
    // The confirmation chat opens only on a real order number, and only where this page switched it on.
    const review = chatEnabled(servedContent(page, v.variant), page.workspace_id, storeOfPage(page));
    // A visitor who talked with the assistant before ordering keeps that conversation: it goes on about this order.
    const before = v.chat ? sessionFor(v.chat.id, v.chat.token) : null;
    const chat = (before ? await continueChat(before, page, `lp:${page.id}:${idem}`, review).catch(() => null) : null)
      ?? (review ? await openChat(page, `lp:${page.id}:${idem}`).catch(() => null) : null);
    // A proposed offer the OMS marks hidden is not put to a visitor of a page without the switch.
    const receipt = result.receipt.postOrderOffer && !proposedOffer(page, result.receipt) ? { ...result.receipt, postOrderOffer: null } : result.receipt;
    return c.json(chat ? { ...receipt, chat } : receipt);
  }
  if (result.kind === 'held') return c.json(result.receipt);
  if (result.kind === 'queued') return c.json({ success: true, queued: true, ref: result.ref }, 202);
  if (result.kind === 'in_flight') return c.json({ error: 'طلبك قيد الإرسال، انتظر لحظة' }, 409);
  return c.json(result.body, result.status as 400);
});

publicApp.post('/lp-api/upsell/:slug/:number', async (c) => {
  const rl = rateLimit(`upsell:${clientIp(c)}`, 30, 600_000);
  if (!rl.ok) return limited(c, rl.retryAfter);
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const page = publishedBySlug(c.req.param('slug'));
  const number = c.req.param('number');
  const order = page ? get('SELECT * FROM orders WHERE order_number=? AND page_id=?', number, page.id) : undefined;
  if (!order) return c.json({ error: 'Not found' }, 404);
  const b = await c.req.json().catch(() => null) as { token?: unknown; offerId?: unknown; units?: unknown } | null;
  if (!b || typeof b.token !== 'string' || typeof b.offerId !== 'string') return c.json({ error: 'بيانات غير صالحة' }, 400);
  // §5: an order with a choice per piece needs one for every piece of the new offer; the OMS checks them.
  const units = b.units === undefined ? null : unitIds(b.units);
  if (b.units !== undefined && !units) return c.json({ error: 'بيانات غير صالحة' }, 400);
  // The offer the OMS put to this order after it was placed, or one this page sells: never a hidden offer on a page without the switch.
  if (!upsellAllowed(page!, order, b.offerId, await pageProduct(page!))) return c.json({ error: 'العرض غير متاح', reason: 'OFFER_GONE' }, 404);
  try {
    const r = await omsFor(storeOfPage(page)).addToOrder(number, { token: b.token, offerId: b.offerId, ...(units?.length ? { units: units.map((variantId) => ({ variantId })) } : {}) });
    run('UPDATE orders SET total=? WHERE id=?', r.total, order.id);
    run('UPDATE stats_daily SET revenue=revenue+? WHERE page_id=? AND day=? AND variant=?', r.added, order.page_id, new Date(order.created_at).toISOString().slice(0, 10), order.variant);
    // No second Purchase: one order is one sale on every ad platform, whatever was accepted afterwards.
    return c.json(r);
  } catch (e) {
    if (e instanceof OmsRejected) return c.json(e.body, e.status as 400);
    return c.json({ error: 'تعذر تبديل العرض الآن' }, 503);
  }
});

const leadBody = z.object({ key: z.string().regex(IDEM), name: z.string().trim().max(80).default(''), phone: z.string().trim().min(6).max(25), city: z.string().trim().max(60).default(''), attr: z.unknown().optional(),
  // The browser's AbandonedCart event id (first save of the session) and the offer on screen, for the server's copy.
  fx: z.string().regex(FX_ID).optional(), offerId: z.string().max(64).optional() });

publicApp.post('/lp-api/lead/:slug', async (c) => {
  const rl = rateLimit(`lead:${clientIp(c)}`, 40, 600_000);
  if (!rl.ok || !sameOrigin(c) || isBot(c.req.header('user-agent') ?? '')) return c.body(null, 204);
  const page = publishedBySlug(c.req.param('slug'));
  const parsed = leadBody.safeParse(await c.req.json().catch(() => null));
  if (!page?.product_id || !parsed.success) return c.body(null, 204);
  const product = await pageProduct(page);
  const b = parsed.data;
  if (!product || !isValidPhone(b.phone, product.country)) return c.body(null, 204);
  const now = Date.now(), phone = phoneForMatching(b.phone, product.country);
  // The cart keeps the ad it came from (contract «pages.abandoned-cart-with-attribution»), so a recovered cart keeps it too.
  const attribution = JSON.stringify(omsAttribution(b.attr, `${config.publicBase}/lp/${page.slug}`));
  run(`INSERT INTO leads(id,workspace_id,page_id,session_key,name_enc,phone_enc,phone_hash,city,attribution,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(page_id,session_key) DO UPDATE SET name_enc=excluded.name_enc, phone_enc=excluded.phone_enc, phone_hash=excluded.phone_hash, city=excluded.city, attribution=excluded.attribution, updated_at=excluded.updated_at WHERE status='new'`,
    uid(), page.workspace_id, page.id, b.key, encrypt(b.name), encrypt(phone), sha256(phone), b.city, attribution, now, now);
  // The cart is saved with a valid phone: Meta hears AbandonedCart from the server too, with the browser's id. No name, no phone.
  if (b.fx) {
    const a = omsAttribution(b.attr);
    const offer = product.offers.find((o) => o.id === b.offerId);
    void sendFunnel(page, 'AbandonedCart', b.fx, { currency: product.currency, ...(offer ? { value: offer.price, offer_id: offer.id } : {}) },
      { ip: clientIp(c), ua: c.req.header('user-agent') ?? '', fbp: a.fbp, fbc: fbcOf(a), country: product.country }).catch(() => {});
  }
  return c.body(null, 204);
});

publicApp.post('/lp-api/e', async (c) => {
  const ip = clientIp(c);
  // A cap even for an unknown address, sized so a busy minute still counts in full.
  if (!rateLimit(`beacon:${ip}`, 2400, 60_000).ok) return c.body(null, 204);
  const text = await c.req.text();
  if (text.length > 400) return c.body(null, 204);
  let j: any; try { j = JSON.parse(text); } catch { return c.body(null, 204); }
  if (typeof j?.p !== 'string' || (j.v !== 'a' && j.v !== 'b')) return c.body(null, 204);
  if (isBot(c.req.header('user-agent') ?? '') || !get(`SELECT 1 x FROM pages WHERE id=? AND status='published'`, j.p)) return c.body(null, 204);
  const dims = visitorDims(ip, c.req.header('user-agent') ?? '');
  // The visitor's own clock: when people in that market browse, not when the server does.
  if (Number.isInteger(j.w) && Number.isInteger(j.h) && j.w >= 0 && j.w <= 6 && j.h >= 0 && j.h <= 23) dims.hw = `${j.w}-${j.h}`;
  // The «فتح الكيبورد» setting the page ran with; an older island sends none, and the visit stays unknown.
  if (j.f === 0 || j.f === 1) dims.af = j.f ? 'on' : 'off';
  // The order's Purchase as the browser fired it, per pixel: counted against what the server sent (capi.ts).
  if (j.t === 'px') {
    const ids = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.length <= 40).slice(0, 10) : []);
    if (typeof j.e === 'string' && j.e.length <= 64) recordBrowserFires(j.p, j.e, ids(j.x), ids(j.k));
    return c.body(null, 204);
  }
  if (j.t === 'view') {
    bumpStats(j.p, j.v, 'views'); bumpSource(j.p, typeof j.u === 'string' ? j.u : '', 'views'); bumpDims(j.p, dims, 'views');
    if (j.n === 1) bumpStats(j.p, j.v, 'visitors');
  } else if (j.t === 'ic') { bumpStats(j.p, j.v, 'ics'); delete dims.hw; bumpDims(j.p, dims, 'ics'); }
  return c.body(null, 204);
});

// â”€â”€ the order-form funnel, server side (Meta custom events with the browser's own event id) â”€â”€
const fxBody = z.object({ e: z.enum(FUNNEL_EVENTS), id: z.string().regex(FX_ID), d: z.unknown().optional(), attr: z.unknown().optional() });

/** What the event carries, from the OMS's own figures where it can be: the browser only says which offer or governorate. */
async function funnelData(page: Row, e: FunnelEvent, d: FunnelData): Promise<FunnelData | null> {
  const product = await pageProduct(page);
  if (!product) return null;
  if (e === 'OfferSelected') {
    const o = product.offers.find((x) => x.id === d.offer_id);
    return o ? { offer_id: o.id, offer_name: o.name, qty: piecesOf(o), value: o.price, currency: product.currency } : null;
  }
  if (e === 'GovernorateSelected') {
    // A governorate from the page's own list goes along; typed text never does.
    const regions = (await omsFor(storeOfPage(page)).geo(product.country).catch(() => null))?.regions ?? [];
    return d.governorate && regions.some((r) => r.name === d.governorate) ? { governorate: d.governorate } : {};
  }
  return { currency: product.currency, ...(d.value != null ? { value: d.value } : {}) };
}

publicApp.post('/lp-api/fx/:slug', async (c) => {
  const ip = clientIp(c), ua = c.req.header('user-agent') ?? '';
  if (!rateLimit(`fx:${ip}`, 60, 600_000).ok || !sameOrigin(c) || isBot(ua)) return c.body(null, 204);
  if (Number(c.req.header('content-length') ?? 0) > 4096) return c.body(null, 204);
  const page = publishedBySlug(c.req.param('slug'));
  const parsed = fxBody.safeParse(await c.req.json().catch(() => null));
  // AbandonedCart comes only with the cart itself (/lp-api/lead), where the phone is checked.
  if (!page?.product_id || !parsed.success || parsed.data.e === 'AbandonedCart') return c.body(null, 204);
  const { e, id } = parsed.data;
  const data = await funnelData(page, e, cleanFunnelData(parsed.data.d));
  if (!data) return c.body(null, 204);
  const a = omsAttribution(parsed.data.attr);
  const country = (await pageProduct(page))?.country;
  void sendFunnel(page, e, id, data, { ip, ua, fbp: a.fbp, fbc: fbcOf(a), country }).catch(() => {});
  return c.body(null, 204);
});

publicApp.post('/webhooks/oms', async (c) => {
  const body = await c.req.text();
  const ts = c.req.header('x-zaki-timestamp') ?? '';
  const sig = c.req.header('x-zaki-signature') ?? '';
  const delivery = c.req.header('x-zaki-delivery') ?? '';
  const expected = `sha256=${hmac(config.omsWebhookSecret, `${ts}.${body}`)}`;
  if (!safeEqual(sig, expected)) return c.json({ error: 'bad signature' }, 401);
  if (Math.abs(Date.now() - Number(ts)) > 600_000) return c.json({ error: 'stale' }, 401);
  if (delivery) {
    const fresh = run('INSERT OR IGNORE INTO inbox(delivery_id,received_at) VALUES(?,?)', delivery, Date.now());
    if (fresh.changes === 0) return c.json({ ok: true, duplicate: true });
  }
  let env: any; try { env = JSON.parse(body); } catch { return c.json({ error: 'bad json' }, 400); }
  if (typeof env?.event !== 'string' || typeof env?.data !== 'object') return c.json({ error: 'bad envelope' }, 400);
  handleOmsEvent(env.event, env.data);
  return c.json({ ok: true });
});

// ── the OMS «صفحات ذكي» order-status events (its installed-apps outbox) ──
// Signed with the secret made on «البكسل» (status-secret.ts): HMAC-SHA256(secret, "<X-Zaki-Timestamp>.<raw body>").
// Body: { event: 'pages.order_status', at, data: { idempotency_key, order_id, order_number, page_id, status, status_at } },
// no customer data and no amounts. Deduped on data.idempotency_key; confirmed / delivered start a custom-conversion
// moment (omsStatusMoment), cancelled / returned are only recorded. Any 2xx = delivered for the OMS.
publicApp.post('/webhooks/oms/order-status', async (c) => {
  const secret = statusSecret();
  const body = await c.req.text(); // raw, before any parsing: the signature covers these exact bytes
  if (!secret) return c.json({ error: 'not configured' }, 401);
  const ts = c.req.header('x-zaki-timestamp') ?? '';
  const sig = c.req.header('x-zaki-signature') ?? '';
  if (!safeEqual(sig, `sha256=${hmac(secret, `${ts}.${body}`)}`)) return c.json({ error: 'bad signature' }, 401);
  if (!/^\d{10,16}$/.test(ts) || Math.abs(Date.now() - Number(ts)) > 300_000) return c.json({ error: 'stale' }, 401);
  if (c.req.header('x-zaki-event') !== 'pages.order_status') return c.json({ ok: true, ignored: true });
  let env: any; try { env = JSON.parse(body); } catch { return c.json({ error: 'bad json' }, 400); }
  const d = env?.data;
  if (env?.event !== 'pages.order_status' || !d || typeof d !== 'object') return c.json({ ok: true, ignored: true });
  const key = typeof d.idempotency_key === 'string' && d.idempotency_key.length <= 300 ? d.idempotency_key : '';
  const status = typeof d.status === 'string' ? d.status.slice(0, 20) : '';
  if (!key || !status) return c.json({ error: 'bad event' }, 400);
  const statusAt = Date.parse(typeof d.status_at === 'string' ? d.status_at : '') || Date.now();
  const number = typeof d.order_number === 'string' ? d.order_number.slice(0, 64) : '';
  if (run('INSERT OR IGNORE INTO status_inbox(idem,order_number,status,status_at,received_at) VALUES(?,?,?,?,?)', key, number || null, status, statusAt, Date.now()).changes === 0) return c.json({ ok: true, duplicate: true });
  // The order Pages sent: its number, on the page the OMS names (a page id that does not match is not ours to act on).
  const o = number ? get('SELECT id, page_id, variant, created_at, oms_state FROM orders WHERE order_number=?', number) : undefined;
  if (!o || (typeof d.page_id === 'string' && d.page_id && d.page_id !== o.page_id)) return c.json({ ok: true, matched: false });
  run('UPDATE status_inbox SET matched=1 WHERE idem=?', key);
  // The order's state on Pages, and the dashboard's «تأكيد وتسليم» counts (the owner, 02/12: «رجوع الحالات من الـOMS للصفحات مش
  // ظاهر»): this hook is the one the OMS sends now, so it records the state as the older webhook did — counted once per state.
  const STATES: Record<string, 'confirmed' | 'delivered' | 'cancelled' | 'returned' | 'shipped'> = { confirmed: 'confirmed', delivered: 'delivered', cancelled: 'cancelled', returned: 'returned', shipped: 'shipped' };
  const state = STATES[status];
  if (state && o.oms_state !== state) {
    run('UPDATE orders SET oms_state=? WHERE id=?', state, o.id);
    if (state !== 'shipped') bumpStats(o.page_id, o.variant, state, 0, today(o.created_at));
  }
  const moment = omsStatusMoment(env);
  // The OMS sends no amounts: the order's own total goes with the event. More than 7 days after the order → «متأخّر».
  const queued = moment ? enqueueCustom(o.id, moment, null, null, statusAt) : 0;
  return c.json({ ok: true, matched: true, ...(moment ? { moment, queued } : {}) });
});

// Caddy on-demand TLS asks here before issuing a certificate.
publicApp.get('/internal/tls-allow', (c) => {
  // Only the local reverse proxy asks this; from the internet it would be a domain-enumeration oracle.
  if (config.trustProxy && c.req.header('x-forwarded-for') && config.production) return c.text('no', 404);
  const d = get('SELECT 1 x FROM domains WHERE host=? AND verified_at IS NOT NULL', (c.req.query('domain') ?? '').toLowerCase());
  return d ? c.text('ok') : c.text('no', 404);
});

publicApp.get('/robots.txt', (c) => c.text(`User-agent: *\nDisallow: /admin\nDisallow: /admin-api\nDisallow: /lp-api\nSitemap: ${config.publicBase}/sitemap.xml\n`));
publicApp.get('/sitemap.xml', (c) => {
  const pages = all(`SELECT slug, live, published_at FROM pages WHERE status='published'`).filter((p) => !JSON.parse(p.live ?? '{}').seo?.noindex);
  c.header('Content-Type', 'application/xml; charset=utf-8');
  return c.body(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((p) => `<url><loc>${config.publicBase}/lp/${p.slug}</loc><lastmod>${new Date(p.published_at).toISOString().slice(0, 10)}</lastmod></url>`).join('')}</urlset>`);
});

/** Every store's key answers the OMS health door (one store: exactly the old check). */
const omsHealthAll = async () => ({ ok: (await Promise.all(allStores().map((s) => omsFor(s.id).health().then((r) => r.ok, () => false)))).every(Boolean) });

publicApp.get('/health', async (c) => {
  let omsOk = false; try { omsOk = (await omsHealthAll()).ok; } catch { /* reported below */ }
  return c.json({ ok: true, oms: omsOk, queued: get(`SELECT COUNT(*) n FROM orders WHERE status='queued'`)!.n });
});

export { OmsDown, sha256, audit };
