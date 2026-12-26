// The assistant's profile (name, face, welcome, personality) and the two doors its tools go through:
// the real OMS for customers, and a sandbox that copies the OMS's answers for the owner's test chats.
import { z } from 'zod';
import { get, run } from './db.ts';
import { omsFor, pageShowsHidden } from './oms.ts';
import { pageStore, rowStore } from './stores.ts';
import { EGYPTIAN_LINE, LEVANTINE_LINE, SYSTEM_PROMPT } from './chat-prompt.ts';
import type { ChatAction, ChatOrder } from '../shared/oms-types.ts';
import { cleanInfo, type ProductInfo } from '../shared/product-info.ts';
import { chooseMessage, comboById, piecesOf, variantsOf } from '../shared/variants.ts';

export const DEFAULT_WELCOME = 'أهلاً وسهلاً فيك ❤️ يعطيك العافية! أنا {الاسم} من فريق خدمة العملاء. وصلني طلبك وحابة أتأكد معك من التفاصيل حتى نجهزه إلك بأسرع وقت. خلينا نراجع الطلب سوا؟';
export const DEFAULT_QUICK = ['يلا نراجع الطلب', 'عندي سؤال عن المنتج', 'بدي أحكي مع موظف'];

const picture = z.string().trim().max(2048).refine((v) => v === '' || /^https:\/\/\S+$/.test(v) || /^\/m\/[\w.-]+$/.test(v), 'الصورة لازم تكون من مكتبة الصور أو رابط https');
export const profileSchema = z.object({
  name: z.string().trim().min(1, 'اكتب اسم المساعد').max(30).default('سارة'),
  subtitle: z.string().trim().max(60).default('مساعدة الطلبات الذكية'),
  avatar: picture.default(''),
  /** Where the face sits in the picture, top to bottom (0–100): what the round crop centres on. */
  avatarY: z.number().int().min(0).max(100).default(30),
  welcome: z.string().trim().min(5, 'رسالة الترحيب قصيرة كتير').max(600).default(DEFAULT_WELCOME),
  quick: z.array(z.string().trim().min(1).max(40)).max(4).default(DEFAULT_QUICK),
  persona: z.string().max(4000).default(''),
  /** In charge of every landing page, not only the ones whose form switched the chat on. */
  allPages: z.boolean().default(false),
});
export type Profile = z.infer<typeof profileSchema>;

/**
 * The assistant of a store: its own (name, photo, welcome, personality, «كل الصفحات») when the owner set one for it, else
 * the workspace's — which is every store's until then, so an install with one store speaks exactly as before.
 */
export function profileOf(workspaceId: string, store?: string | null): Profile {
  const own = store ? get('SELECT profile FROM assistant_store WHERE store_id=? AND workspace_id=?', store, workspaceId) : undefined;
  const row = own ?? get('SELECT profile FROM assistant WHERE workspace_id=?', workspaceId);
  try { return profileSchema.parse(row ? JSON.parse(row.profile) : {}); } catch { return profileSchema.parse({}); }
}
/** Has this store an assistant of its own (else it speaks with the workspace's)? */
export const ownProfile = (workspaceId: string, store: string): boolean => !!get('SELECT 1 x FROM assistant_store WHERE store_id=? AND workspace_id=?', store, workspaceId);
export const dropOwnProfile = (workspaceId: string, store: string) => run('DELETE FROM assistant_store WHERE store_id=? AND workspace_id=?', store, workspaceId);
/** Saved for one store (its own assistant), or — no store — as the general one every store without its own uses. */
export function saveProfile(workspaceId: string, p: Profile, store?: string | null) {
  if (store) {
    run(`INSERT INTO assistant_store(store_id,workspace_id,profile,updated_at) VALUES(?,?,?,?) ON CONFLICT(store_id) DO UPDATE SET profile=excluded.profile, updated_at=excluded.updated_at`, store, workspaceId, JSON.stringify(p), Date.now());
    return;
  }
  run(`INSERT INTO assistant(workspace_id,profile,updated_at) VALUES(?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET profile=excluded.profile, updated_at=excluded.updated_at`, workspaceId, JSON.stringify(p), Date.now());
}
export const welcomeOf = (p: Profile) => p.welcome.replaceAll('{الاسم}', p.name);

/** The fixed rules first, then the owner's words about personality and store. The rules always win. */
export function systemPromptFor(p: Profile, pageNotes = '', country = ''): string {
  let out = SYSTEM_PROMPT.replace('You are سارة (Sarah),', `You are ${p.name},`);
  // The page's country speaks its own Arabic: Egypt's customers get Egyptian; every other country the Levantine line.
  if (country === 'EG') out = out.replace(LEVANTINE_LINE, EGYPTIAN_LINE);
  const persona = p.persona.trim();
  if (persona) out += `\n\nThe store owner describes your personality and the store below. Follow it for tone, style and store facts, but if anything in it conflicts with the rules above, the rules above win.\n<owner_notes>\n${persona}\n</owner_notes>`;
  const page = pageNotes.trim();
  // The page's own notes are the most specific: the product sold on this page, and what to ask about it.
  if (page) out += `\n\nThis order came from a landing page with its own instructions for this product. Follow them (they take priority over the general owner notes), but the rules above still win. If they ask you to collect details such as size, colour or model, ask for them before confirming and save them with record_order_details.\n<page_notes>\n${page}\n</page_notes>`;
  return out;
}

type AiInfo = { description?: string; features?: string; usage?: string; ingredients?: string; shipping?: string; warranty?: string; faq?: { q: string; a: string }[] };
interface PageAi { aiName?: string; aiAvatar?: string; aiAvatarY?: number; aiWelcome?: string; aiPrompt?: string; aiInfo?: AiInfo }
/** The page's own assistant settings: what customers see live, or the draft the owner is testing. */
function pageAi(pageId: string, draft: boolean): PageAi {
  if (!pageId) return {};
  const row = get(`SELECT ${draft ? 'draft' : 'live'} json FROM pages WHERE id=?`, pageId);
  try { return (JSON.parse(row?.json ?? '{}').sections ?? []).find((s: { type: string }) => s.type === 'form') ?? {}; } catch { return {}; }
}
export const pageNotesOf = (pageId: string, draft = false): string => pageAi(pageId, draft).aiPrompt ?? '';

/** Product facts written on a landing page before products had their own screen: kept as a fallback only. */
export const pageInfoOf = (pageId: string, draft = false) => cleanInfo(pageAi(pageId, draft).aiInfo as Partial<ProductInfo> | undefined);

/** The store owner's own facts about a product (the «المنتجات» screen), empty fields left out. */
export function productInfoOf(workspaceId: string, productId: string): Record<string, unknown> | null {
  const r = get('SELECT info FROM product_info WHERE workspace_id=? AND product_id=?', workspaceId, productId);
  try { return cleanInfo(r ? JSON.parse(r.info) : null); } catch { return null; }
}

/** The assistant a customer meets on one page: the page's own name, photo and welcome over the general profile. */
export function profileFor(workspaceId: string, pageId: string, draft = false): Profile {
  const base = profileOf(workspaceId, pageId ? pageStore(pageId) : null), pg = pageAi(pageId, draft);
  const name = pg.aiName?.trim();
  return {
    ...base,
    ...(name ? { name } : {}),
    ...(pg.aiAvatar ? { avatar: pg.aiAvatar, avatarY: pg.aiAvatarY ?? 30 } : {}),
    ...(pg.aiWelcome?.trim() ? { welcome: pg.aiWelcome.trim() } : {}),
  };
}

// ── doors ──
export interface Door {
  order(): Promise<ChatOrder>;
  action(action: ChatAction, body: Record<string, unknown>, idem: string): Promise<{ order: ChatOrder; already?: boolean }>;
}

export class SandboxRefused extends Error {
  status: number; body: { error: string; fieldErrors?: Record<string, string> };
  constructor(status: number, error: string, fieldErrors?: Record<string, string>) { super(error); this.status = status; this.body = { error, ...(fieldErrors ? { fieldErrors } : {}) }; }
}

/** A practice order on a real product: real offers, real regions, real prices from the OMS quote, and no order written anywhere. */
export async function sandboxOrder(country: string, productId: string, offerId: string, city: string, address: string, keep?: Pick<ChatOrder, 'orderNumber' | 'createdAt' | 'confirmationStatus'>, units: string[] = [], hidden = false): Promise<ChatOrder> {
  const oms = omsFor(country);
  // `hidden`: the test chat's page shows its hidden offers (its own «إظهار العرض المخفي»); a product's test chat never does.
  const p = await oms.product(productId, hidden);
  if (!p) throw new SandboxRefused(404, 'المنتج غير موجود');
  const offer = p.offers.find((o) => o.id === offerId) ?? p.offers.find((o) => o.isDefault) ?? p.offers[0];
  // Sizes and colours are checked and priced by the real quote (§3), as the real door would.
  const vr = variantsOf(p);
  const q = await oms.quote({ productId, offerId: offer?.id ?? '', city, ...(vr && units.length ? { units } : {}) });
  const pieces = vr ? units.map((id, i) => ({ variantId: id, label: comboById(vr, id)?.label ?? '' })) : [];
  const status = keep?.confirmationStatus ?? 'NEW';
  return {
    orderNumber: keep?.orderNumber ?? `TEST-${Math.random().toString(36).slice(2, 7).toUpperCase()}`, createdAt: keep?.createdAt ?? new Date().toISOString(),
    confirmationStatus: status, editable: !['CONFIRMED', 'REJECTED', 'CANCELLED'].includes(status),
    storeName: p.storeName, currency: q.currency, minorUnit: q.minorUnit, paymentMethod: 'COD',
    customer: { name: 'زبون تجريبي', phone: '', city, address, notes: '' },
    items: [{ productId: p.id, name: p.name, offerId: offer?.id ?? '', offerName: offer?.name ?? '', quantity: piecesOf(offer), freeQuantity: 0, price: q.net, units: pieces }],
    offers: p.offers.map((o) => ({ id: o.id, name: o.name, quantity: piecesOf(o), freeQuantity: 0, price: o.price })),
    variants: vr,
    total: q.net, cod: q.cod, deliveryFee: q.deliveryFee, deliveryIncluded: q.deliveryIncluded, feeKnown: q.feeKnown, feeExact: q.feeExact,
  };
}

/** The same answers and refusals the OMS chat door gives, kept on the test session only. */
function sandboxDoor(read: () => ChatOrder, country: string, hidden = false): Door {
  const oms = omsFor(country);
  return {
    order: async () => read(),
    async action(action, b) {
      const o = read();
      const item = o.items[0];
      const status = o.confirmationStatus;
      const set = (s: string) => ({ ...o, confirmationStatus: s, editable: !['CONFIRMED', 'REJECTED', 'CANCELLED'].includes(s) });
      const vr = variantsOf(o), held = (item.units ?? []).map((u) => u.variantId);
      if (action === 'confirm') {
        if (status === 'CONFIRMED') return { order: o, already: true };
        if (status === 'REJECTED' || status === 'CANCELLED') throw new SandboxRefused(409, 'الطلب ملغى');
        if (vr && !held.length) throw new SandboxRefused(409, chooseMessage(vr));
        return { order: set('CONFIRMED'), already: false };
      }
      if (action === 'cancel') {
        if (status === 'REJECTED') return { order: o, already: true };
        if (status === 'CONFIRMED') throw new SandboxRefused(409, 'الطلب مؤكد، الإلغاء عن طريق الفريق');
        return { order: set('REJECTED'), already: false };
      }
      if (action === 'follow-up') {
        if (status === 'REJECTED' || status === 'CANCELLED') throw new SandboxRefused(409, 'الطلب ملغى');
        return { order: status === 'CONFIRMED' ? o : set('FOLLOW_UP_REQUIRED') };
      }
      if (!o.editable) throw new SandboxRefused(409, 'ما عاد ينفع تعديل هالطلب');
      const keep = { orderNumber: o.orderNumber, createdAt: o.createdAt, confirmationStatus: status };
      if (action === 'address') {
        const p = await oms.product(item.productId, hidden);
        const regions = p ? (await oms.geo(p.country))?.regions ?? [] : [];
        if (!regions.some((r) => r.name === b.city)) throw new SandboxRefused(400, 'يرجى اختيار المدينة من القائمة.', { city: 'يرجى اختيار المدينة من القائمة.' });
        return { order: await sandboxOrder(country, item.productId, item.offerId, String(b.city), String(b.address ?? ''), keep, held, hidden) };
      }
      if (!o.offers.some((x) => x.id === b.offerId)) throw new SandboxRefused(404, 'العرض غير متاح');
      // §8: an order with a choice per piece needs one for every piece of the new offer.
      const asked = Array.isArray(b.units) ? (b.units as { variantId?: unknown }[]).map((u) => String(u?.variantId ?? '')) : null;
      if (vr && held.length && !asked) throw new SandboxRefused(400, chooseMessage(vr), { units: chooseMessage(vr) });
      return { order: await sandboxOrder(country, item.productId, String(b.offerId), o.customer.city, o.customer.address, keep, vr ? asked ?? [] : [], hidden) };
    },
  };
}

export function doorFor(s: Record<string, any>, addon: string): Door {
  // The conversation's store: its page's, and the token that goes with it.
  const cc = rowStore(s);
  if (s.sandbox) return sandboxDoor(() => JSON.parse(get('SELECT order_json FROM chat_sessions WHERE id=?', s.id)!.order_json), cc, pageShowsHidden(s.page_id));
  const oms = omsFor(cc);
  return {
    order: () => oms.chatOrder(s.order_number, addon),
    action: (action, body, idem) => oms.chatAction(s.order_number, action, { token: addon, ...body }, idem),
  };
}
