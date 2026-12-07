// Development stand-in for the real OMS, implementing contracts/oms-lp.v1.md.
// Pricing here is a test double of computeCod; production pricing stays in the OMS.
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { IMAGES } from './images.ts';

if (existsSync('.env') && !process.env.ZP_NO_DOTENV) process.loadEnvFile('.env');
const KEY = process.env.OMS_API_KEY ?? '';
const WEBHOOK_SECRET = process.env.OMS_WEBHOOK_SECRET ?? '';
const WEBHOOK_URL = process.env.MOCK_WEBHOOK_URL ?? `http://localhost:${process.env.PORT ?? 4000}/webhooks/oms`;
const PORT = Number(process.env.MOCK_OMS_PORT ?? 4100);
const SELF = `http://localhost:${PORT}`;

const hmac = (s: string, d: string) => createHmac('sha256', s).update(d).digest('hex');
const roundMinor = (x: number, m: number) => { const f = 10 ** m; return Math.sign(x) * Math.round((Math.abs(x) + Number.EPSILON) * f) / f; };
const future = new Date(Date.now() + 3 * 864e5).toISOString();

/**
 * `hidden`: a hidden offer (the «2 + 1 مجاناً» the OMS chat bot keeps for a customer leaving over price). Listed only
 * with `?include_hidden=1`; quote and order still take it when its id is sent explicitly; never an upsell.
 */
interface Offer { id: string; name: string; quantity: number; freeQuantity: number; sellingPrice: number; discount: number; isDefault: boolean; deliveryIncluded: boolean; endsAt: string | null; sortOrder: number; postOrder?: boolean; hidden?: boolean }
/** §1 variants as the OMS stores them: each combination's own stock (null: not counted), and whether it is still sold. */
interface Combo { id: string; values: string[]; priceDelta: number; active: boolean; stock: number | null }
interface Variants { options: { id: string; name: string; values: { id: string; label: string; swatch: string | null }[] }[]; combos: Combo[] }
interface Product { id: string; sku: string; name: string; description: string; images: string[]; basePrice: number; currency: string; minorUnit: number; country: string; storeName?: string; storeId?: string; status: string; storeActive: boolean; availableStock: number | null; offers: Offer[]; variants?: Variants | null }

const SIZES = [['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL']] as const;
const COLOURS = [['black', 'أسود', '#111111'], ['navy', 'كحلي', '#1f2a44'], ['white', 'أبيض', '#f5f5f5']] as const;
/** A clothes item: S–XL × three colours. No «XL · كحلي»; «M · أبيض» sold out; «L · أسود» has 3 left; XL costs 2 more per piece. */
const shirtVariants = (): Variants => ({
  options: [
    { id: 'o-size', name: 'المقاس', values: SIZES.map(([id, label]) => ({ id: `sz-${id}`, label, swatch: null })) },
    { id: 'o-colour', name: 'اللون', values: COLOURS.map(([id, label, swatch]) => ({ id: `cl-${id}`, label, swatch })) },
  ],
  combos: SIZES.flatMap(([s]) => COLOURS.filter(([c]) => !(s === 'xl' && c === 'navy')).map(([c]) => ({
    id: `v-${s}-${c}`, values: [`sz-${s}`, `cl-${c}`], priceDelta: s === 'xl' ? 2 : 0, active: true,
    stock: s === 'm' && c === 'white' ? 0 : s === 'l' && c === 'black' ? 3 : null,
  }))),
});

const O = (id: string, name: string, quantity: number, freeQuantity: number, sellingPrice: number, x: Partial<Offer> = {}): Offer =>
  ({ id, name, quantity, freeQuantity, sellingPrice, discount: 0, isDefault: false, deliveryIncluded: false, endsAt: null, sortOrder: 0, ...x });

export const products: Product[] = [
  { id: 'prod-honey', sku: 'HONEY-1', name: 'عسل السدر الجبلي', description: 'عسل سدر من مناحل جبلية، عبوة زجاجية محكمة الإغلاق.', images: [`${SELF}/img/honey.svg`, `${SELF}/img/honey2.svg`, `${SELF}/img/honey3.svg`], basePrice: 15, currency: 'JOD', minorUnit: 3, country: 'JO', status: 'ACTIVE', storeActive: true, availableStock: 14,
    offers: [
      O('of-h1', 'عبوة واحدة', 1, 0, 15, { sortOrder: 0 }),
      O('of-h2', 'عبوتان', 2, 0, 25, { discount: 3, isDefault: true, deliveryIncluded: true, sortOrder: 1, endsAt: future }),
      O('of-h3', 'ثلاث عبوات + واحدة هدية', 4, 0, 45, { deliveryIncluded: true, sortOrder: 2 }),
      O('of-h-rescue', '2 + 1 مجاناً', 3, 0, 22, { deliveryIncluded: true, sortOrder: 3, hidden: true }),
    ] },
  { id: 'prod-lamp', sku: 'LAMP-1', name: 'مصباح القراءة القابل للشحن', description: 'مصباح مكتبي يُشحن بكابل USB مع ثلاث درجات إضاءة.', images: [`${SELF}/img/lamp.svg`], basePrice: 185000, currency: 'SYP', minorUnit: 0, country: 'SY', status: 'ACTIVE', storeActive: true, availableStock: null,
    offers: [O('of-l1', 'قطعة واحدة', 1, 0, 185000, { isDefault: true }), O('of-l2', 'قطعتان', 2, 0, 340000, { sortOrder: 1, deliveryIncluded: true })], variants: null },
  { id: 'prod-shirt', sku: 'SHIRT-1', name: 'قميص قطني كلاسيك', description: 'قميص قطن ناعم بقصة مريحة، بأربع مقاسات وثلاثة ألوان.', images: [`${SELF}/img/lamp.svg`], basePrice: 12, currency: 'JOD', minorUnit: 3, country: 'JO', storeId: 'st-jo-fashion', storeName: 'متجر الأزياء', status: 'ACTIVE', storeActive: true, availableStock: null,
    offers: [
      O('of-s1', 'قطعة واحدة', 1, 0, 12, { isDefault: true }),
      O('of-s2', 'قطعتان', 2, 0, 22, { sortOrder: 1 }),
      // The gift is only the owner's wording: three pieces in all, and the OMS says so in `quantity` (freeQuantity stays 0).
      O('of-s3', 'قطعتان + الثالثة هدية', 3, 0, 30, { sortOrder: 2, deliveryIncluded: true }),
      // The same deal as an older OMS sent it, split 2 + 1: still three pieces.
      O('of-s3-old', 'قطعتان + الثالثة هدية (قديم)', 2, 1, 30, { sortOrder: 3, deliveryIncluded: true }),
    ], variants: shirtVariants() },
  { id: 'prod-archived', sku: 'OLD-1', name: 'منتج مؤرشف (للاختبار)', description: '', images: [], basePrice: 10, currency: 'JOD', minorUnit: 3, country: 'JO', status: 'ARCHIVED', storeActive: true, availableStock: 0, offers: [] },
];

const REGIONS: Record<string, { id: string; name: string; fee: number }[]> = {
  JO: [{ id: 'r-amm', name: 'عمّان', fee: 2.5 }, { id: 'r-irb', name: 'إربد', fee: 3 }, { id: 'r-zar', name: 'الزرقاء', fee: 2.75 }, { id: 'r-aqb', name: 'العقبة', fee: 4 }],
  SY: [{ id: 'r-dam', name: 'دمشق', fee: 25000 }, { id: 'r-alp', name: 'حلب', fee: 35000 }, { id: 'r-lat', name: 'اللاذقية', fee: 30000 }, { id: 'r-hom', name: 'حمص', fee: 30000 }],
};
export const BLACKLIST = new Set(['0790000000']);

// §4: the ad an order came from, mapped and cleaned the way the real door does (the OMS's v1/landing-attribution.ts).
// A bad value is dropped, never a reason to refuse the order. The real door seals fbc/fbp; this double keeps them plain.
const META_SOURCES = new Set(['facebook', 'fb', 'instagram', 'ig', 'meta']);
const META_COOKIE = /^fb\.\d+\.\d+\.\S+$/;
const clean = (v: unknown, max: number, shape?: RegExp): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  // eslint-disable-next-line no-control-regex
  return !s || s.length > max || /[\u0000-\u001f\u007f]/.test(s) || (shape && !shape.test(s)) ? null : s;
};
function adOf(b: any) {
  const a: Record<string, unknown> = b.attribution && typeof b.attribution === 'object' && !Array.isArray(b.attribution) ? b.attribution : {};
  const source = clean(a.utm_source, 100);
  return {
    adId: clean(a.utm_content, 100), metaCampaignId: clean(a.utm_campaign, 100), refCode: clean(a.utm_term, 100),
    adSourceType: clean(a.fbclid, 2048) || (source && META_SOURCES.has(source.toLowerCase())) ? 'meta' : null,
    externalLandingPageId: clean(b.landingPageId, 64), fbc: clean(a.fbc, 500, META_COOKIE), fbp: clean(a.fbp, 200, META_COOKIE),
    clientUserAgent: clean(b.client_user_agent, 512), lpPurchaseEventId: clean(b.event_id, 100),
  };
}

interface Stored { orderNumber: string; total: number; net: number; fee: number; included: boolean; token: string; productId: string; payload: any; ad: ReturnType<typeof adOf>; at: number; addOns: string[]; swapTo: string | null; swapped: boolean; status?: string; log?: string[];
  /** §4: the variant of every piece ([] when none); `needsUnits`: a variant product ordered without them, for staff to ask. */
  units: string[]; delta: number; needsUnits?: boolean }
export const orders: Stored[] = [];
const byIdem = new Map<string, unknown>();
const phoneSlot = new Map<string, number>();
const seq = { n: 0 };
let forcedDown = false;
let keyRevoked = false;
/** System tokens the mock accepts besides OMS_API_KEY. */
// A system token minted on «توكنات الأنظمة»: bound to one country («البلد»), or null for every country — and, within it,
// to one store («المتجر»), or null for every store of that country.
const systemTokens = new Map<string, string | null>();
const tokenStores = new Map<string, string>();
/** Every call and the key it carried (its last 6 characters, or 'env'): which country's token went where. */
const callLog: { key: string; method: string; path: string; query: string }[] = [];
const keyTail = (presented: string) => (presented === KEY ? 'env' : presented.slice(-6));
const presentedOf = (c: { req: { header: (n: string) => string | undefined } }) => /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? '';
/** The country the calling key is bound to; null = every country (the environment's key, or an unbound system token). */
const boundOf = (c: { req: { header: (n: string) => string | undefined } }): string | null => systemTokens.get(presentedOf(c)) ?? null;
/** May this key touch something of that country? */
const sees = (c: { req: { header: (n: string) => string | undefined } }, country: string | null | undefined) => { const b = boundOf(c); return !b || b === country; };
/** The store the calling key is bound to (null = every store of its country). */
const storeOf = (c: { req: { header: (n: string) => string | undefined } }): string | null => tokenStores.get(presentedOf(c)) ?? null;
/** May this key touch this product: its country, and its store when the key is bound to one? */
const seesProduct = (c: { req: { header: (n: string) => string | undefined } }, p: Product | undefined) => { const s = storeOf(c); return !!p && sees(c, p.country) && (!s || s === storeIdOf(p)); };
const storeIdOf = (p: Product) => p.storeId ?? (p.country === 'JO' ? 'st-jo' : 'st-sy');
/** Which token each accepted call carried: 'env' or the system token's last 6 characters (a test reads it). */
const authLog: string[] = [];

/** `flagged`: asked with include_hidden=1, so every offer says whether it is hidden. */
const view = (o: Offer, m: number, flagged = false) => {
  const price = roundMinor(o.sellingPrice - o.discount, m);
  return { id: o.id, name: o.name, quantity: o.quantity, freeQuantity: o.freeQuantity, price, listPrice: o.discount > 0 ? o.sellingPrice : null, compareAtPrice: null, isDefault: o.isDefault, deliveryIncluded: o.deliveryIncluded, endsAt: o.endsAt, sortOrder: o.sortOrder, ...(flagged ? { hidden: !!o.hidden } : {}) };
};
// §1: only sold combinations are listed; the stock number only on the single product, and only 1..20.
const comboLabel = (v: Variants, c: Combo) => c.values.map((id, k) => v.options[k]?.values.find((x) => x.id === id)?.label ?? '').join(' · ');
const variantsView = (v: Variants | null | undefined, detail: boolean) => (v ? {
  options: v.options,
  combinations: v.combos.filter((c) => c.active).map((c) => ({ id: c.id, values: c.values, label: comboLabel(v, c), priceDelta: c.priceDelta, available: c.stock === null || c.stock > 0, availableStock: detail && c.stock !== null && c.stock >= 1 && c.stock <= 20 ? c.stock : null })),
} : null);
// An older OMS leaves «variants» out: a product seeded without the key keeps it out.
// `withHidden`: `?include_hidden=1` lists the hidden offers too, each offer marked `hidden`; without it the answer is as before.
const productView = (p: Product, detail = false, withHidden = false) => {
  const { variants, ...rest } = p;
  return { ...rest, storeId: storeIdOf(p), storeName: p.storeName ?? (p.country === 'JO' ? 'متجر الأردن' : 'متجر سوريا'), offers: p.offers.filter((o) => !o.postOrder && (withHidden || !o.hidden)).map((o) => view(o, p.minorUnit, withHidden)), ...('variants' in p ? { variants: variantsView(variants, detail) } : {}) };
};

const netOf = (o: Offer, p: Product) => roundMinor(o.sellingPrice - o.discount, p.minorUnit);

/** §3/§4: the choice for every piece, checked the way the real door does. `held`: ids this order already holds (they are free to it). */
const chooseMsg = (v: Variants) => `يرجى اختيار ${v.options.map((o) => o.name).join(' و')} لكل قطعة.`;
type UnitsOk = { ok: true; ids: string[]; delta: number };
type UnitsBad = { ok: false; body: { error: string; fieldErrors: Record<string, string> } };
function checkUnits(p: Product, offer: Offer | undefined, ids: string[], held: string[] = []): UnitsOk | UnitsBad {
  const v = p.variants;
  if (!v) return { ok: true, ids: [], delta: 0 };
  const required = offer ? offer.quantity + offer.freeQuantity : 1;
  const bad = (msg: string, i?: number): UnitsBad => ({ ok: false, body: { error: msg, fieldErrors: i === undefined ? { units: msg } : { units: msg, [`units.${i}`]: msg } } });
  if (ids.length !== required) return bad(chooseMsg(v));
  const need = new Map<string, number>();
  let delta = 0;
  for (let i = 0; i < ids.length; i++) {
    const c = v.combos.find((x) => x.id === ids[i] && x.active);
    if (!c) return bad('أحد الخيارات المختارة لم يعد متاحًا. أعد تحميل الصفحة.', i);
    need.set(c.id, (need.get(c.id) ?? 0) + 1);
    const free = c.stock === null ? Infinity : c.stock + held.filter((x) => x === c.id).length;
    if (need.get(c.id)! > free) return bad(free <= 0 ? `نفد «${comboLabel(v, c)}». اختر خيارًا آخر.` : `لا تكفي الكمية المتوفرة من «${comboLabel(v, c)}». اختر خيارًا آخر.`, i);
    delta += c.priceDelta;
  }
  return { ok: true, ids, delta: roundMinor(delta, p.minorUnit) };
}
/** Takes the pieces out of stock (and puts back the ones the order held before). */
function reserve(p: Product, ids: string[], release: string[] = []) {
  for (const [list, sign] of [[release, 1], [ids, -1]] as const) for (const id of list) { const c = p.variants?.combos.find((x) => x.id === id); if (c && c.stock !== null) c.stock += sign; }
}
const unitsFromBody = (u: unknown): string[] | null => (Array.isArray(u) ? u.map((x) => String((x as { variantId?: unknown })?.variantId ?? '')) : null);
/** The real door's rule: the smallest catalogue offer holding more units and costing more. */
function upgradeOf(p: Product, units: number, paid: number): Offer | null {
  const size = (o: Offer) => o.quantity + o.freeQuantity;
  return p.offers.filter((o) => !o.hidden && size(o) > units && netOf(o, p) > paid).sort((a, b) => size(a) - size(b))[0] ?? null;
}

/** `delta`: the pieces' priceDelta sum, free pieces included; part of the goods like the offer price. */
function price(p: Product, offerId: string, city: string, delta = 0) {
  const offer = p.offers.find((o) => o.id === offerId && !o.postOrder);
  const subtotal = roundMinor((offer ? offer.sellingPrice : p.basePrice) + delta, p.minorUnit);
  const discount = offer?.discount ?? 0;
  const net = roundMinor(subtotal - discount, p.minorUnit);
  const region = REGIONS[p.country]?.find((r) => r.name === city) ?? null;
  const included = offer?.deliveryIncluded ?? false;
  const fee = region?.fee ?? 0;
  const cod = included ? net : roundMinor(net + fee, p.minorUnit);
  return { subtotal, discount, net, deliveryFee: included ? 0 : fee, deliveryIncluded: included, feeKnown: included || !!region, feeExact: true, cod, currency: p.currency, minorUnit: p.minorUnit, region: region ? { id: region.id, name: region.name } : null, variantsDelta: delta, unitsRequired: p.variants ? (offer ? offer.quantity + offer.freeQuantity : 1) : 0, offer };
}

const envelope = (code: string) => ({ error: { code, message: code, details: null }, request_id: 'mock' });

const app = new Hono();
app.get('/img/:f', (c) => {
  const svg = IMAGES[c.req.param('f')];
  if (!svg) return c.notFound();
  c.header('Content-Type', 'image/svg+xml');
  c.header('Cache-Control', 'public, max-age=3600');
  return c.body(svg);
});

app.use('/api/v1/landing/*', async (c, next) => {
  if (forcedDown) return c.json({ error: 'down' }, 503);
  const presented = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? '';
  // The environment's landing key, or a system token minted on «توكنات الأنظمة» (added by /__mock/tokens).
  if (keyRevoked || !(presented === KEY || systemTokens.has(presented))) return c.json(envelope('TOKEN_INVALID'), 401);
  // The staff-updates reader polls every few seconds (and an older key may keep reading the threads it opened): kept apart.
  if (!c.req.path.endsWith('/chat/updates')) { authLog.push(keyTail(presented)); if (authLog.length > 500) authLog.shift(); }
  callLog.push({ key: keyTail(presented), method: c.req.method, path: c.req.path.replace('/api/v1/landing', ''), query: new URL(c.req.url).search });
  if (callLog.length > 2000) callLog.shift();
  await next();
});
const api = new Hono();
api.get('/health', (c) => c.json({ ok: true }));
// The stores a key sees (contract: «GET /stores»): every store, its country's, or its one store.
const MOCK_STORES = [
  { id: 'st-jo', name: 'متجر الأردن', active: true, country: 'JO', countryName: 'الأردن', currency: 'JOD', minorUnit: 3 },
  { id: 'st-jo-fashion', name: 'متجر الأزياء', active: true, country: 'JO', countryName: 'الأردن', currency: 'JOD', minorUnit: 3 },
  { id: 'st-sy', name: 'متجر سوريا', active: true, country: 'SY', countryName: 'سوريا', currency: 'SYP', minorUnit: 0 },
];
api.get('/stores', (c) => { const s = storeOf(c); return c.json({ stores: MOCK_STORES.filter((x) => sees(c, x.country) && (!s || s === x.id)) }); });
const withHidden = (c: { req: { query: (k: string) => string | undefined } }) => c.req.query('include_hidden') === '1';
api.get('/products', (c) => c.json({ products: products.filter((p) => seesProduct(c, p)).map((p) => productView(p, false, withHidden(c))) }));
api.get('/products/:id', (c) => { const p = products.find((x) => x.id === c.req.param('id')); return p && seesProduct(c, p) ? c.json(productView(p, true, withHidden(c))) : c.json(envelope('NOT_FOUND'), 404); });
api.get('/geo/:country', (c) => !sees(c, c.req.param('country')) ? c.json(envelope('NOT_FOUND'), 404) : c.json({ country: c.req.param('country'), regions: (REGIONS[c.req.param('country')] ?? []).map(({ id, name }) => ({ id, name })) }));
api.get('/quote', (c) => {
  const p = products.find((x) => x.id === c.req.query('productId'));
  if (!p || !seesProduct(c, p)) return c.json({ error: 'هذا العرض لم يعد متاحًا' }, 409);
  const city = c.req.query('city') ?? '';
  if (!REGIONS[p.country]?.some((r) => r.name === city)) return c.json({ error: 'يرجى اختيار المدينة من القائمة.', fieldErrors: { city: 'يرجى اختيار المدينة من القائمة.' } }, 400);
  const offerId = c.req.query('offerId') ?? '';
  // §3: without units, the offer's base price; with them, every piece checked and its delta priced in.
  const raw = c.req.query('units');
  let delta = 0;
  if (raw !== undefined && p.variants) {
    const u = checkUnits(p, p.offers.find((o) => o.id === offerId && !o.postOrder), raw ? raw.split(',') : []);
    if (!u.ok) return c.json(u.body, 400);
    delta = u.delta;
  }
  const { offer: _o, ...q } = price(p, offerId, city, delta);
  return c.json(q);
});
api.post('/orders', async (c) => {
  const key = c.req.header('idempotency-key') ?? '';
  if (!key) return c.json(envelope('IDEMPOTENCY_KEY_REQUIRED'), 400);
  if (byIdem.has(key)) return c.json(byIdem.get(key) as object);
  const b = await c.req.json();
  const p = products.find((x) => x.id === b.productId);
  if (!p) return c.json({ error: 'هذا المنتج غير متاح للطلب حاليًا' }, 400);
  // A key bound to another country (or another store): refused, nothing written.
  if (!seesProduct(c, p)) return c.json({ error: 'هذا العرض لم يعد متاحًا' }, 409);
  if (p.status !== 'ACTIVE' || !p.storeActive) return c.json({ error: 'هذه الصفحة لا تقبل الطلبات حاليًا' }, 409);
  const live = p.offers.filter((o) => !o.postOrder);
  if (live.length && !live.some((o) => o.id === b.offerId && (!o.endsAt || Date.parse(o.endsAt) > Date.now())))
    return c.json({ error: 'يرجى التأكد من صحة بيانات الطلب.', fieldErrors: { offerId: 'يرجى اختيار أحد العروض.' } }, 400);
  if ((b.city ?? "") !== "" && !REGIONS[p.country]?.some((r) => r.name === b.city)) return c.json({ error: 'يرجى التأكد من صحة بيانات الطلب.', fieldErrors: { city: 'يرجى اختيار المدينة من القائمة.' } }, 400);
  if (BLACKLIST.has(String(b.phone).replace(/\D/g, ''))) return c.json({ error: 'تعذر إرسال الطلب، يرجى التواصل معنا' }, 400);
  // §4: with units, every piece checked against what is free now; without them, a variant product is still taken and flagged.
  const unitIds = p.variants ? unitsFromBody(b.units) : null;
  const u = unitIds ? checkUnits(p, live.find((o) => o.id === b.offerId), unitIds) : null;
  if (u && !u.ok) return c.json(u.body, 400);
  const slot = `${b.landingPageId}:${b.phone}`;
  if ((phoneSlot.get(slot) ?? 0) > Date.now()) { c.header('Retry-After', '300'); return c.json({ error: 'تم استلام طلبك بالفعل. سنتواصل معك قريبًا' }, 429); }
  phoneSlot.set(slot, Date.now() + 300_000);
  const units = u?.ok ? u.ids : [], delta = u?.ok ? u.delta : 0;
  reserve(p, units);
  const q = price(p, b.offerId, b.city, delta);
  const prefix = p.country;
  const orderNumber = `${prefix}-${new Date().getFullYear()}-${String(++seq.n).padStart(4, '0')}`;
  const token = randomUUID();
  const chosen = p.offers.find((o) => o.id === b.offerId);
  const po = upgradeOf(p, chosen ? chosen.quantity + chosen.freeQuantity : 1, q.net);
  const receipt = {
    success: true, orderNumber, addonToken: token,
    postOrderOffer: po ? { id: po.id, name: po.name, quantity: po.quantity, freeQuantity: po.freeQuantity, price: netOf(po, p), listPrice: null } : null,
    postOrderWindowMinutes: 15, total: q.net, currency: p.currency, recommendations: [],
    cod: q.cod, deliveryFee: q.deliveryFee, deliveryIncluded: q.deliveryIncluded, feeKnown: q.feeKnown, feeExact: q.feeExact,
  };
  orders.push({ orderNumber, total: q.net, net: q.net, fee: q.deliveryFee, included: q.deliveryIncluded, token, productId: p.id, payload: b, ad: adOf(b), at: Date.now(), addOns: [], swapTo: po?.id ?? null, swapped: false, units, delta, ...(p.variants && !units.length ? { needsUnits: true } : {}) });
  byIdem.set(key, receipt);
  return c.json(receipt, 201);
});
api.post('/orders/:n/post-order-offer', async (c) => {
  if (!c.req.header('idempotency-key')) return c.json(envelope('IDEMPOTENCY_KEY_REQUIRED'), 400);
  const o = orders.find((x) => x.orderNumber === c.req.param('n'));
  const b = await c.req.json();
  if (o && !sees(c, products.find((x) => x.id === o.productId)?.country)) return c.json(envelope('No such order'), 404);
  if (!o || b.token !== o.token) return c.json({ error: 'الرمز غير صالح' }, 401);
  const p = products.find((x) => x.id === o.productId)!;
  if (o.swapped) return c.json({ error: 'هذا العرض مضاف لطلبك', reason: 'ALREADY_ADDED' }, 409);
  const offer = p.offers.find((x) => x.id === b.offerId && x.id === o.swapTo);
  if (!offer) return c.json({ error: 'العرض غير متاح', reason: 'OFFER_GONE' }, 404);
  // §5: an order with a choice per piece needs one for every piece of the new offer; without, they stay optional.
  const asked = p.variants ? unitsFromBody(b.units) : null;
  if (p.variants && o.units.length && !asked) return c.json({ error: chooseMsg(p.variants), fieldErrors: { units: chooseMsg(p.variants) } }, 400);
  const u = asked ? checkUnits(p, offer, asked, o.units) : null;
  if (u && !u.ok) return c.json(u.body, 400);
  const before = o.total;
  const units = u?.ok ? u.ids : o.units, delta = u?.ok ? u.delta : o.delta;
  if (u?.ok) reserve(p, units, o.units);
  const q = price(p, offer.id, o.payload.city, delta);
  // The same order and the same line: the offer changes, nothing is added beside it.
  Object.assign(o, { swapped: true, total: q.net, net: q.net, fee: q.deliveryFee, included: q.deliveryIncluded, units, delta, needsUnits: !!p.variants && !units.length, payload: { ...o.payload, offerId: offer.id } });
  return c.json({ total: q.net, added: roundMinor(q.net - before, p.minorUnit), currency: p.currency, offer: { id: offer.id, name: offer.name, quantity: offer.quantity, freeQuantity: offer.freeQuantity, price: q.net }, cod: q.cod, deliveryFee: q.deliveryFee, deliveryIncluded: q.deliveryIncluded, feeKnown: q.feeKnown, feeExact: q.feeExact }, 201);
});
// §8: the confirmation chat's door. Same rules as the real one: the order's addon token, 72 hours, OMS-owned money.
const OPEN_STATUSES = new Set(['NEW', 'IN_PROGRESS', 'NO_ANSWER', 'FOLLOW_UP_REQUIRED', 'POSTPONED']);
const chatIdem = new Map<string, { status: number; body: unknown }>();
function chatView(o: Stored) {
  const p = products.find((x) => x.id === o.productId)!;
  const offer = p.offers.find((x) => x.id === o.payload.offerId);
  const q = price(p, o.payload.offerId, o.payload.city, o.delta);
  const status = o.status ?? 'NEW';
  const v = p.variants;
  const units = v ? o.units.map((id) => { const cb = v.combos.find((x) => x.id === id); return { variantId: id, label: cb ? comboLabel(v, cb) : '' }; }) : [];
  return {
    orderNumber: o.orderNumber, createdAt: new Date(o.at).toISOString(), confirmationStatus: status, editable: OPEN_STATUSES.has(status),
    storeName: productView(p).storeName, currency: p.currency, minorUnit: p.minorUnit, paymentMethod: 'COD',
    customer: { name: o.payload.full_name, phone: o.payload.phone, city: o.payload.city, address: o.payload.address, notes: o.payload.notes ?? '' },
    items: [{ productId: p.id, name: p.name, offerId: offer?.id ?? '', offerName: offer?.name ?? '', quantity: offer?.quantity ?? 1, freeQuantity: offer?.freeQuantity ?? 0, price: q.net, units }],
    offers: p.offers.filter((x) => !x.postOrder && !x.hidden).map((x) => ({ id: x.id, name: x.name, quantity: x.quantity, freeQuantity: x.freeQuantity, price: netOf(x, p) })),
    variants: variantsView(v, true),
    total: q.net, cod: q.cod, deliveryFee: q.deliveryFee, deliveryIncluded: q.deliveryIncluded, feeKnown: q.feeKnown, feeExact: q.feeExact,
  };
}
function owned(n: string, token: unknown, bound: string | null = null): Stored | number {
  const o = orders.find((x) => x.orderNumber === n);
  if (!o) return 404;
  if (bound && products.find((x) => x.id === o.productId)?.country !== bound) return 404;
  if (token !== o.token || Date.now() - o.at > 72 * 3600_000) return 401;
  return o;
}
api.get('/orders/:n', (c) => {
  const o = owned(c.req.param('n'), c.req.query('token'), boundOf(c));
  if (o === 404) return c.json(envelope('NOT_FOUND'), 404);
  if (o === 401) return c.json({ error: 'الرمز غير صالح' }, 401);
  return c.json(chatView(o as Stored));
});
api.post('/orders/:n/:action{confirm|cancel|address|offer|follow-up}', async (c) => {
  const action = c.req.param('action');
  const key = c.req.header('idempotency-key');
  // The real door requires a key on every write.
  if (!key) return c.json(envelope('IDEMPOTENCY_KEY_REQUIRED'), 400);
  const b = await c.req.json().catch(() => ({}));
  const o = owned(c.req.param('n'), b.token, boundOf(c));
  if (o === 404) return c.json(envelope('NOT_FOUND'), 404);
  if (o === 401) return c.json({ error: 'الرمز غير صالح' }, 401);
  const ord = o as Stored;
  const slot = `${ord.orderNumber}:${action}:${key}`;
  if (slot && chatIdem.has(slot)) { const r = chatIdem.get(slot)!; return c.json(r.body as object, r.status as 200); }
  const done = (status: number, body: unknown) => { if (slot) chatIdem.set(slot, { status, body }); return c.json(body as object, status as 200); };
  const status = ord.status ?? 'NEW';
  const log = (line: string) => { (ord.log ??= []).push(`مساعد الطلبات الآلي (صفحة الهبوط): ${line}`); };
  const p = products.find((x) => x.id === ord.productId)!;
  if (action === 'confirm') {
    if (status === 'CONFIRMED') return done(200, { order: chatView(ord), already: true });
    if (!OPEN_STATUSES.has(status)) return done(409, { error: 'الطلب ملغى', reason: 'NOT_ELIGIBLE' });
    if (p.variants && !ord.units.length) return done(409, { error: chooseMsg(p.variants), reason: 'UNITS_REQUIRED' });
    ord.status = 'CONFIRMED'; log('تأكيد');
    return done(200, { order: chatView(ord), already: false });
  }
  if (action === 'cancel') {
    if (status === 'REJECTED' || status === 'CANCELLED') return done(200, { order: chatView(ord), already: true });
    if (status === 'CONFIRMED') return done(409, { error: 'الطلب مؤكد، الإلغاء عن طريق الفريق' });
    ord.status = 'REJECTED'; log(`إلغاء: ${String(b.reason ?? '')}`);
    return done(200, { order: chatView(ord), already: false });
  }
  if (action === 'follow-up') {
    if (status === 'CANCELLED' || status === 'REJECTED') return done(409, { error: 'الطلب ملغى' });
    if (status !== 'CONFIRMED') ord.status = 'FOLLOW_UP_REQUIRED';
    log(`${b.kind === 'human' ? 'طلب موظف' : 'طلب اتصال'}: ${String(b.note ?? '')}`);
    return done(200, { order: chatView(ord) });
  }
  if (!OPEN_STATUSES.has(status)) return done(409, { error: 'ما عاد ينفع تعديل هالطلب' });
  if (action === 'address') {
    if (!REGIONS[p.country]?.some((r) => r.name === b.city)) return done(400, { error: 'يرجى اختيار المدينة من القائمة.', fieldErrors: { city: 'يرجى اختيار المدينة من القائمة.' } });
    if (typeof b.address !== 'string' || b.address.trim().length < 5) return done(400, { error: 'العنوان قصير', fieldErrors: { address: 'العنوان قصير' } });
    ord.payload = { ...ord.payload, city: b.city, address: b.address.trim() }; log('تعديل العنوان');
  } else {
    const offer = p.offers.find((x) => x.id === b.offerId && !x.postOrder);
    if (!offer) return done(404, envelope('OFFER_NOT_FOUND'));
    // §8: the same rule as §5; the current offer with units only changes the pieces' choices.
    const asked = p.variants && b.units !== undefined ? unitsFromBody(b.units) : null;
    if (p.variants && ord.units.length && !asked) return done(400, { error: chooseMsg(p.variants), fieldErrors: { units: chooseMsg(p.variants) } });
    const u = asked ? checkUnits(p, offer, asked, ord.units) : null;
    if (u && !u.ok) return done(400, u.body);
    if (u?.ok) { reserve(p, u.ids, ord.units); Object.assign(ord, { units: u.ids, delta: u.delta, needsUnits: false }); }
    ord.payload = { ...ord.payload, offerId: offer.id }; log(`تبديل العرض إلى ${offer.name}${u?.ok ? ` (${u.ids.length} قطعة باختياراتها)` : ''}`);
  }
  const q = price(p, ord.payload.offerId, ord.payload.city, ord.delta);
  Object.assign(ord, { total: q.net, net: q.net, fee: q.deliveryFee, included: q.deliveryIncluded });
  return done(200, { order: chatView(ord) });
});
// §9: abandoned carts, upserted by externalId; one that became an order is marked recovered.
export const carts = new Map<string, Record<string, unknown> & { status: string; orderNumber?: string | null; updates: number }>();
let cartsOff = false;
api.post('/abandoned-carts', async (c) => {
  if (cartsOff) return c.html('<h1>404</h1>', 404); // an OMS that has not built the door yet
  if (!c.req.header('idempotency-key')) return c.json(envelope('IDEMPOTENCY_KEY_REQUIRED'), 400);
  const b = await c.req.json().catch(() => ({}));
  if (typeof b.externalId !== 'string' || !b.externalId || typeof b.phone !== 'string' || !b.phone) return c.json({ error: 'بيانات السلة ناقصة' }, 400);
  // A bound key stamps its own country; a body that names another one is refused.
  const bound = boundOf(c);
  if (bound && b.country && b.country !== bound) return c.json({ error: 'البلد لا يطابق مفتاح النظام' }, 400);
  if (bound) b.country = bound;
  const had = carts.get(b.externalId);
  if (had && !sees(c, had.country as string)) return c.json(envelope('NOT_FOUND'), 404);
  // A cart the team already worked on keeps its status; only its data changes.
  carts.set(b.externalId, { ...b, status: had?.status ?? 'NEW', updates: (had?.updates ?? 0) + 1 });
  return c.json({ id: `cart-${b.externalId.slice(0, 8)}`, status: carts.get(b.externalId)!.status }, had ? 200 : 201);
});
api.post('/abandoned-carts/:id/recovered', async (c) => {
  if (!c.req.header('idempotency-key')) return c.json(envelope('IDEMPOTENCY_KEY_REQUIRED'), 400);
  const cart = carts.get(c.req.param('id'));
  if (!cart || !sees(c, cart.country as string)) return c.json(envelope('NOT_FOUND'), 404);
  const b = await c.req.json().catch(() => ({}));
  cart.status = 'RECOVERED'; cart.orderNumber = b.orderNumber ?? null;
  return c.json({ status: 'RECOVERED' });
});
// §11: «رسائل اللاندينج» — every chat conversation relayed line by line (each line once, by its id), and what the staff do
// read back in order behind a cursor. The staff's side is driven by the dev controls below.
type ChatThread = { meta: Record<string, unknown>; lines: { id: string; role: string; text: string; images?: string[] }[]; botPaused: boolean; relays: number; country: string | null; key: string };
export const chatThreads = new Map<string, ChatThread>();
const chatEvents: { seq: number; id: string; sessionId: string; kind: 'staff' | 'paused' | 'resumed'; text?: string; at: string }[] = [];
let chatOff = false;
api.post('/chat/messages', async (c) => {
  if (chatOff) return c.html('<h1>404</h1>', 404); // an OMS that has not built the door yet
  if (!c.req.header('idempotency-key')) return c.json(envelope('IDEMPOTENCY_KEY_REQUIRED'), 400);
  const b = await c.req.json().catch(() => ({}));
  if (typeof b.sessionId !== 'string' || !b.sessionId) return c.json({ error: 'المحادثة تحتاج معرّفها (sessionId).' }, 400);
  const had = chatThreads.get(b.sessionId);
  // A bound key sees only its country's threads; a thread an every-country key opened (country null) is not one of them.
  const bound = boundOf(c);
  if (had && bound && had.country !== bound) return c.json(envelope('No such thread'), 404);
  const t: ChatThread = had ?? { meta: {}, lines: [], botPaused: false, relays: 0, country: bound, key: keyTail(presentedOf(c)) };
  const { messages, ...meta } = b;
  for (const [k, v] of Object.entries(meta)) if (v !== null && v !== undefined && v !== '') t.meta[k] = v;
  let written = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (t.lines.some((x) => x.id === m.id)) continue;
    t.lines.push({ id: String(m.id), role: String(m.role), text: String(m.text), ...(Array.isArray(m.images) ? { images: m.images.map(String) } : {}) }); written++;
  }
  t.relays++;
  chatThreads.set(b.sessionId, t);
  return c.json({ threadId: `th-${b.sessionId.slice(0, 8)}`, botPaused: t.botPaused, written }, had ? 200 : 201);
});
api.get('/chat/updates', (c) => {
  if (chatOff) return c.html('<h1>404</h1>', 404);
  const after = Number(c.req.query('after') ?? 0);
  const bound = boundOf(c);
  const out = chatEvents.filter((e) => e.seq > after && (!bound || chatThreads.get(e.sessionId)?.country === bound)).slice(0, 200);
  return c.json({ updates: out.map((e) => ({ ...e, seq: String(e.seq) })), cursor: String(out.at(-1)?.seq ?? after), more: false });
});
const chatEvent = (sessionId: string, kind: 'staff' | 'paused' | 'resumed', text?: string) =>
  chatEvents.push({ seq: chatEvents.length + 1, id: randomUUID(), sessionId, kind, ...(text ? { text } : {}), at: new Date().toISOString() });
app.get('/__mock/chat', (c) => c.json({ threads: [...chatThreads.entries()].map(([sessionId, t]) => ({ sessionId, ...t })) }));
app.post('/__mock/chat-off', async (c) => { chatOff = (await c.req.json()).off; return c.json({ chatOff }); });
/** A staff reply from the inbox: the first one pauses the bot, as the real OMS does. */
app.post('/__mock/chat/reply', async (c) => {
  const { sessionId, text } = await c.req.json();
  const t = chatThreads.get(sessionId);
  if (!t) return c.json({ error: 'nf' }, 404);
  if (!t.botPaused) { t.botPaused = true; chatEvent(sessionId, 'paused'); }
  chatEvent(sessionId, 'staff', text);
  return c.json({ ok: true });
});
/** «رجّع للبوت». */
app.post('/__mock/chat/resume', async (c) => {
  const { sessionId } = await c.req.json();
  const t = chatThreads.get(sessionId);
  if (!t) return c.json({ error: 'nf' }, 404);
  if (t.botPaused) { t.botPaused = false; chatEvent(sessionId, 'resumed'); }
  return c.json({ ok: true });
});
app.get('/__mock/carts', (c) => c.json({ carts: [...carts.entries()].map(([id, v]) => ({ id, ...v })) }));
app.post('/__mock/carts-off', async (c) => { cartsOff = (await c.req.json()).off; return c.json({ cartsOff }); });
app.post('/__mock/cart-status', async (c) => { const { id, status } = await c.req.json(); const cart = carts.get(id); if (cart) cart.status = status; return c.json({ ok: !!cart }); });
app.route('/api/v1/landing', api);

async function emit(event: string, data: object) {
  const body = JSON.stringify({ event, at: new Date().toISOString(), data });
  const ts = String(Date.now());
  const r = await fetch(WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-zaki-event': event, 'x-zaki-delivery': randomUUID(), 'x-zaki-timestamp': ts, 'x-zaki-signature': `sha256=${hmac(WEBHOOK_SECRET, `${ts}.${body}`)}` }, body });
  return r.status;
}

// Dev-only controls, also used by the tests.
app.get('/__mock/orders', (c) => c.json({ orders }));
app.post('/__mock/down', async (c) => { forcedDown = (await c.req.json()).down; return c.json({ forcedDown }); });
app.post('/__mock/tokens', async (c) => {
  const b = await c.req.json() as { add?: string; revoke?: string; country?: string; store?: string };
  if (b.add) systemTokens.set(b.add, b.country ?? null);
  if (b.add && b.store) tokenStores.set(b.add, b.store);
  if (b.revoke) systemTokens.delete(b.revoke);
  return c.json({ count: systemTokens.size });
});
app.get('/__mock/auth-log', (c) => c.json({ log: authLog }));
app.get('/__mock/calls', (c) => c.json({ calls: callLog }));
app.post('/__mock/bad-key',async (c) => { keyRevoked = (await c.req.json()).bad; return c.json({ keyRevoked }); });
app.post('/__mock/emit', async (c) => {
  const { event, orderNumber, productId } = await c.req.json();
  const o = orders.find((x) => x.orderNumber === orderNumber);
  return c.json({ status: await emit(event, o ? { orderId: orderNumber, orderNumber, total: o.total, currency: 'JOD', quantity: 1, items: 1, pieces: 1, productId: o.productId, productName: '', source: 'Landing Page', storeId: 's', city: o.payload.city } : { productId }) });
});
app.post('/__mock/status', async (c) => {
  const { orderNumber, status } = await c.req.json();
  const o = orders.find((x) => x.orderNumber === orderNumber);
  if (!o) return c.json({ error: 'nf' }, 404);
  o.status = status;
  return c.json({ ok: true });
});
app.post('/__mock/product', async (c) => {
  const { id, ...patch } = await c.req.json();
  const p = products.find((x) => x.id === id);
  if (!p) return c.json({ error: 'nf' }, 404);
  Object.assign(p, patch);
  return c.json({ ok: true });
});

/** One combination's stock or sold state: `{ productId, id, stock?, active? }`; `{ productId, reset: true }` seeds again. */
app.post('/__mock/variant', async (c) => {
  const b = await c.req.json();
  const p = products.find((x) => x.id === b.productId);
  if (!p?.variants) return c.json({ error: 'nf' }, 404);
  if (b.reset) { p.variants = shirtVariants(); return c.json({ ok: true }); }
  const cb = p.variants.combos.find((x) => x.id === b.id);
  if (!cb) return c.json({ error: 'nf' }, 404);
  if ('stock' in b) cb.stock = b.stock;
  if ('active' in b) cb.active = b.active;
  return c.json({ ok: true });
});

app.get('/', (c) => {
  const rows = orders.slice().reverse().map((o) => `<tr><td dir=ltr>${o.orderNumber}</td><td>${o.payload.full_name}</td><td dir=ltr>${o.payload.phone}</td><td>${o.payload.city}</td><td>${o.net}</td><td>${o.fee}</td><td><b>${o.total}</b></td><td dir=ltr>${o.payload.attribution?.utm_source ?? ''}</td></tr>`).join('');
  return c.html(`<!doctype html><html lang=ar dir=rtl><meta charset=utf-8><title>OMS وهمي</title><body style="font-family:system-ui;padding:24px"><h1>OMS وهمي — الطلبات الواردة (${orders.length})</h1><table border=1 cellpadding=8 style="border-collapse:collapse"><tr><th>الرقم<th>الاسم<th>الهاتف<th>المدينة<th>البضاعة<th>التوصيل<th>المجموع<th>المصدر</tr>${rows}</table></body></html>`);
});

serve({ fetch: app.fetch, port: PORT }, (i) => console.log(`[mock-oms] http://localhost:${i.port}/`));
