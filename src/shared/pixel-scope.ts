// Where a pixel runs, and the custom-conversion moments. Pure: shared by the server (which pages load a pixel,
// which orders a server event goes for) and the «البكسل» screen (the words it shows).
//
// A pixel row used to carry only `page_ids` (NULL = every page, a list = those pages). That stays exactly as it
// was: a row with no `scope` reads its scope from `page_ids`, so an old database fires the same events.

export type PixelScope = 'ALL' | 'LANDING' | 'PAGES' | 'COUNTRY';
export const SCOPES: PixelScope[] = ['ALL', 'LANDING', 'PAGES', 'COUNTRY'];

export interface ScopeRow { scope?: string | null; page_ids?: string | null; country?: string | null; store_id?: string | null }
/**
 * The page being served or the order's page: kind 'landing' | 'store'; country = the product's (OMS) country; store =
 * the store the page belongs to (stores.ts). A pixel of one store never runs on another store's page.
 */
export interface ScopePage { id: string; kind?: string | null; country?: string | null; store?: string | null }

/** The markets the order form knows (phone-rules.ts), with the name the screen shows. */
export const COUNTRIES: { code: string; name: string }[] = [
  { code: 'JO', name: 'الأردن' }, { code: 'SY', name: 'سوريا' }, { code: 'IQ', name: 'العراق' },
  { code: 'SA', name: 'السعودية' }, { code: 'AE', name: 'الإمارات' }, { code: 'EG', name: 'مصر' },
];

export function scopeOf(row: ScopeRow): PixelScope {
  if (row.scope && (SCOPES as string[]).includes(row.scope)) return row.scope as PixelScope;
  return row.page_ids ? 'PAGES' : 'ALL';
}

export function pageIdsOf(row: ScopeRow): string[] {
  if (!row.page_ids) return [];
  try { const v = JSON.parse(row.page_ids); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}

/**
 * Does this pixel run on (and report the orders of) this page? First its store — a pixel with no store (from before
 * stores) runs on every store, as it always did — then its scope within it.
 */
export function pixelCovers(row: ScopeRow, page: ScopePage): boolean {
  if (row.store_id && page.store !== undefined && page.store !== null && row.store_id !== page.store) return false;
  switch (scopeOf(row)) {
    case 'ALL': return true;
    case 'LANDING': return (page.kind ?? 'landing') === 'landing';
    case 'PAGES': return pageIdsOf(row).includes(page.id);
    case 'COUNTRY': return !!row.country && !!page.country && row.country === page.country;
  }
}

// ── custom conversions («التحويلات المخصّصة») ─────────────────────────────
export type Moment = 'submit' | 'confirmed' | 'delivered_paid';
export const MOMENTS: { value: Moment; label: string; hint: string; suggested: string }[] = [
  { value: 'submit', label: 'عبّأ النموذج وأرسله', hint: 'أسرع إشارة وأكثرها عدداً — لكنّها تعبئة نموذج، لا بيعة. جزء منها ما بيدفع.', suggested: 'OrderSubmitted' },
  { value: 'confirmed', label: 'تأكّد الطلب', hint: 'بعد ما يردّ الزبون ويوافق. أدقّ من النموذج، وما زال ممكناً أن يرجع الطلب.', suggested: 'OrderConfirmed' },
  { value: 'delivered_paid', label: 'استلم ودفع', hint: 'المال في اليد. أصدق إشارة ممكنة، وتصل بعد يوم إلى أيام — وهذا داخل نافذة إسناد ميتا (7 أيام نقرة).', suggested: 'OrderDelivered' },
];

/** Meta refuses an event older than this; an order that reaches its moment later is marked «متأخّر» and not sent. */
export const LATE_MS = 7 * 864e5;

/** Names Meta already means something by (the pixel sends some of them): a custom conversion must not reuse one. */
const STANDARD = new Set(['purchase', 'lead', 'pageview', 'viewcontent', 'addtocart', 'initiatecheckout', 'addpaymentinfo', 'completeregistration', 'contact', 'subscribe', 'search', 'schedule', 'starttrial', 'submitapplication', 'customizeproduct', 'donate', 'findlocation', 'addtowishlist']);

/** '' when the name is usable, else what is wrong with it (Arabic). */
export function eventNameProblem(name: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_]{2,49}$/.test(name)) return 'اسم الحدث: حروف إنجليزية وأرقام وشرطة سفلية فقط، من 3 إلى 50 خانة، ويبدأ بحرف.';
  if (STANDARD.has(name.toLowerCase())) return `«${name}» حدث قياسي عند ميتا — البكسل يرسله أصلاً وسيتضاعف العدّ. اختر اسماً خاصاً مثل OrderDelivered.`;
  return '';
}

/**
 * THE ADAPTER: which custom-conversion moment an OMS status event means — the one place an OMS event shape is read.
 *
 * - `{ event: 'pages.order_status', data: { status: 'confirmed' | 'delivered' | 'cancelled' | 'returned', … } }`
 *   (the OMS «صفحات ذكي» outbox, received at `/webhooks/oms/order-status`): confirmed → 'confirmed',
 *   delivered → 'delivered_paid' (cash on delivery: delivered is collected); cancelled / returned → null (recorded only).
 * - The app-events webhook (`/webhooks/oms`, contract §7): `order.confirmed` → 'confirmed', `order.delivered` →
 *   'delivered_paid'. Both doors may report the same order: a moment is sent once per order and pixel whichever comes first.
 * - Anything else → null.
 */
export function omsStatusMoment(payload: { event?: unknown; data?: unknown }): 'confirmed' | 'delivered_paid' | null {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data as Record<string, unknown> : {};
  if (payload?.event === 'pages.order_status') return data.status === 'confirmed' ? 'confirmed' : data.status === 'delivered' ? 'delivered_paid' : null;
  if (payload?.event === 'order.confirmed') return 'confirmed';
  if (payload?.event === 'order.delivered') return 'delivered_paid';
  return null;
}

/** The one-time migration of existing rows (db.ts runs it at start): the scope a row's page_ids always meant. */
export const SCOPE_MIGRATION_SQL = `UPDATE pixels SET scope = CASE WHEN page_ids IS NULL THEN 'ALL' ELSE 'PAGES' END WHERE scope IS NULL`;

/** A pixel row as the page's island receives it (the `px` entries of #lp-cfg): unchanged by the scope work. */
export function publicPixelOf(p: { platform: string; pixel_id: string; order_event: string; send_view: unknown; send_atc: unknown; send_ic: unknown; capi_token?: unknown; capi_on?: string | null }) {
  return {
    platform: p.platform as 'META' | 'TIKTOK' | 'SNAPCHAT' | 'GOOGLE', pixelId: p.pixel_id, orderEvent: p.order_event as 'Purchase' | 'Lead',
    sendViewContent: !!p.send_view, sendAddToCart: !!p.send_atc, sendInitiateCheckout: !!p.send_ic,
    purchaseOnServer: !!p.capi_token && p.capi_on !== 'created',
  };
}
