// The server side of the pixels, as proof and as a check: every Conversions API call is logged with what the
// platform answered (capi_log), browser Purchase fires are counted per pixel per day (pixel_daily), and the
// order-form funnel goes to Meta as custom events with the browser's own event id.
//
// Nothing here stores or logs customer data: ids, statuses, Meta's events_received / fbtrace_id, and errors
// with any token scrubbed out. The IP and browser of a funnel event go to Meta in the request and nowhere else.
import { all, get, run, today, uid, type Row } from './db.ts';
import { config } from './config.ts';
import { decrypt, sha256 } from './secrets.ts';
import { FAILS_IN_A_ROW, failureText, pixelWarnings, SHORT_REASON, type Warning } from '../shared/capi-health.ts';
import { scrub } from './capi-outcome.ts';
import type { FunnelData, FunnelEvent } from '../shared/funnel.ts';
import { metaOutcome, networkOutcome, type Outcome } from './capi-outcome.ts';
export { capiIp, metaOutcome, metaUserData, networkOutcome, scrub, type Outcome } from './capi-outcome.ts';
import { pixelCovers } from '../shared/pixel-scope.ts';
import { capiIp } from './capi-outcome.ts';

export interface LogTarget { workspaceId: string; pixelRow: string; platform: string; pixelId: string; eventName: string; eventId: string; orderId?: string | null; orderNumber?: string | null; test?: boolean }

let prunedAt = 0;
export function logCapi(t: LogTarget, o: Outcome): void {
  const now = Date.now();
  run(`INSERT INTO capi_log(workspace_id,pixel_row,platform,pixel_id,event_name,event_id,order_id,order_number,sent_at,day,http_status,events_received,fbtrace_id,error_code,error_subcode,error_message,ok,test)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    t.workspaceId, t.pixelRow, t.platform, t.pixelId, t.eventName, t.eventId, t.orderId ?? null, t.orderNumber ?? null, now, today(now),
    o.httpStatus, o.eventsReceived, o.fbtraceId, o.errorCode, o.errorSubcode, o.errorMessage, o.ok ? 1 : 0, t.test ? 1 : 0);
  // Kept for two months: enough for the 14-day table and a look back.
  if (now - prunedAt > 3600_000) { prunedAt = now; run('DELETE FROM capi_log WHERE sent_at<?', now - 60 * 864e5); }
}

/** One POST to Meta's `/{pixel}/events` (or the Dataset set for it), logged, never throwing. */
export async function postMeta(px: Row, events: object[], target: Omit<LogTarget, 'workspaceId' | 'pixelRow' | 'platform' | 'pixelId'>, testCode?: string | null): Promise<Outcome> {
  const token = decrypt(px.capi_token);
  let o: Outcome;
  try {
    const r = await fetch(`${config.metaGraphBase}/${px.capi_dataset || px.pixel_id}/events`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ data: events, access_token: token, ...(testCode ? { test_event_code: testCode } : {}) }),
    });
    o = metaOutcome(r.status, (await r.text()).slice(0, 2000), token);
  } catch (e) { o = networkOutcome(e, token); }
  logCapi({ ...target, workspaceId: px.workspace_id, pixelRow: px.id, platform: px.platform, pixelId: px.pixel_id }, o);
  return o;
}

// ── test event from «البكسل» ────────────────────────────────────────────
/**
 * One Purchase marked with Meta's test_event_code: a made-up order (value 1 USD, order id TEST), a browser id
 * made up on the spot and this server's own name as the browser. No customer's data at all.
 */
export async function sendTestPurchase(px: Row, testCode: string): Promise<Outcome & { eventId: string }> {
  const eventId = `test-${uid()}`;
  const now = Math.floor(Date.now() / 1000);
  const o = await postMeta(px, [{
    event_name: 'Purchase', event_time: now, event_id: eventId, action_source: 'website', event_source_url: `${config.publicBase}/`,
    user_data: { client_user_agent: 'ZakiPages-CAPI-test/1.0', fbp: `fb.1.${Date.now()}.${Math.floor(1e9 + Math.random() * 9e9)}`, external_id: [sha256('zaki-pages-capi-test')] },
    custom_data: { value: 1, currency: 'USD', order_id: 'TEST', content_type: 'product' },
  }], { eventName: 'Purchase', eventId, test: true }, testCode);
  return { ...o, eventId };
}

// ── funnel custom events ────────────────────────────────────────────────
/** country: the product's (OMS) country, for pixels scoped to one; unknown → those pixels are skipped. */
export interface FunnelVisitor { ip: string; ua: string; fbp?: string; fbc?: string; country?: string }

/** Meta pixels of this page with a server token. The funnel is Meta only (TikTok, Snapchat and Google are not sent). */
const serverMetaPixels = (page: Row, country?: string) => all(`SELECT * FROM pixels WHERE workspace_id=? AND enabled=1 AND platform='META' AND capi_token IS NOT NULL`, page.workspace_id)
  .filter((p) => pixelCovers(p, { id: page.id, kind: page.kind ?? 'landing', country: country ?? null }));

/** Sends one funnel event to every such pixel, once per pixel per event id (a repeat is skipped). Returns how many Meta took. */
export async function sendFunnel(page: Row, name: FunnelEvent, eventId: string, data: FunnelData, v: FunnelVisitor): Promise<number> {
  let ok = 0;
  for (const px of serverMetaPixels(page, v.country)) {
    if (get('SELECT 1 x FROM capi_log WHERE event_id=? AND pixel_row=?', eventId, px.id)) continue;
    const o = await postMeta(px, [{
      event_name: name, event_time: Math.floor(Date.now() / 1000), event_id: eventId, action_source: 'website', event_source_url: `${config.publicBase}/lp/${page.slug}`,
      user_data: { client_ip_address: capiIp(v.ip), client_user_agent: v.ua.slice(0, 300) || undefined, fbp: v.fbp, fbc: v.fbc },
      custom_data: { ...data, content_type: 'product', ...(page.product_id ? { content_ids: [page.product_id] } : {}) },
    }], { eventName: name, eventId }, px.capi_test_code);
    if (o.ok) ok++;
  }
  return ok;
}

// ── browser Purchase fires, counted per pixel per day ────────────────────
/**
 * The page says which of its pixels fired the order's Purchase (and on which Meta's library never loaded:
 * blocked). Counted once per order per pixel, and only for an order of this page with this event id.
 */
export function recordBrowserFires(pageId: string, eventId: string, fired: string[], blocked: string[]): number {
  const o = get(`SELECT id, workspace_id, px_seen FROM orders WHERE event_id=? AND page_id=? AND status='sent'`, eventId, pageId);
  if (!o) return 0;
  const seen = new Set<string>(o.px_seen ? JSON.parse(o.px_seen) : []);
  const blockedSet = new Set(blocked);
  let n = 0;
  for (const pixelId of new Set([...fired, ...blocked])) {
    const px = get('SELECT id, order_event FROM pixels WHERE workspace_id=? AND pixel_id=?', o.workspace_id, pixelId);
    if (!px || seen.has(px.id)) continue;
    seen.add(px.id);
    const col = blockedSet.has(pixelId) ? 'browser_blocked' : 'browser';
    run(`INSERT INTO pixel_daily(pixel_row,day,event_name,${col}) VALUES(?,?,?,1) ON CONFLICT(pixel_row,day,event_name) DO UPDATE SET ${col}=${col}+1`, px.id, today(), px.order_event);
    n++;
  }
  if (n) run('UPDATE orders SET px_seen=? WHERE id=?', JSON.stringify([...seen]), o.id);
  return n;
}

// ── what «البكسل» shows ──────────────────────────────────────────────────
export function pixelHealth(p: Row): Warning[] {
  const recent = all('SELECT ok, http_status, error_code, error_subcode, test FROM capi_log WHERE pixel_row=? ORDER BY id DESC LIMIT ?', p.id, FAILS_IN_A_ROW)
    .map((r) => ({ ok: !!r.ok, httpStatus: r.http_status, errorCode: r.error_code, errorSubcode: r.error_subcode, test: !!r.test }));
  return pixelWarnings({ platform: p.platform, enabled: !!p.enabled, hasToken: !!p.capi_token, testCode: p.capi_test_code ?? '' }, recent);
}

export const logView = (r: Row) => ({
  id: r.id, eventName: r.event_name, eventId: r.event_id, orderNumber: r.order_number, sentAt: r.sent_at, httpStatus: r.http_status,
  eventsReceived: r.events_received, fbtraceId: r.fbtrace_id, errorCode: r.error_code, errorSubcode: r.error_subcode, errorMessage: r.error_message, ok: !!r.ok, test: !!r.test,
});
export const lastSends = (pixelRow: string, limit = 10) => all('SELECT * FROM capi_log WHERE pixel_row=? ORDER BY id DESC LIMIT ?', pixelRow, Math.min(200, Math.max(1, limit))).map(logView);

export interface DayRow { day: string; orders: number; browser: number; browserBlocked: number; serverAccepted: number; serverFailed: number }

/**
 * Per day, for one pixel: orders that reached the OMS from its pages, browser fires of the order event, and
 * order events the server sent that Meta accepted (or that still have no accepted send). Days are UTC.
 */
export function dailyCounts(p: Row, days = 14): DayRow[] {
  const n = Math.min(60, Math.max(1, Math.floor(days)));
  const since = today(Date.now() - (n - 1) * 864e5);
  const pageIds: string[] | null = p.page_ids ? JSON.parse(p.page_ids) : null;
  const orders = all(`SELECT date(created_at/1000,'unixepoch') day, page_id, COUNT(*) n FROM orders WHERE workspace_id=? AND status='sent' AND created_at>=? GROUP BY day, page_id`,
    p.workspace_id, Date.parse(`${since}T00:00:00Z`)).filter((r) => !pageIds || pageIds.includes(r.page_id));
  const browser = all('SELECT day, browser, browser_blocked FROM pixel_daily WHERE pixel_row=? AND event_name=? AND day>=?', p.id, p.order_event, since);
  const server = all(`SELECT day, SUM(okmax) accepted, SUM(1-okmax) failed FROM (SELECT event_id, MIN(day) day, MAX(ok) okmax FROM capi_log WHERE pixel_row=? AND test=0 AND order_id IS NOT NULL GROUP BY event_id) WHERE day>=? GROUP BY day`, p.id, since);
  const out: DayRow[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const day = today(Date.now() - i * 864e5);
    const b = browser.find((r) => r.day === day), s = server.find((r) => r.day === day);
    out.push({
      day, orders: orders.filter((r) => r.day === day).reduce((a, r) => a + Number(r.n), 0),
      browser: Number(b?.browser ?? 0), browserBlocked: Number(b?.browser_blocked ?? 0),
      serverAccepted: Number(s?.accepted ?? 0), serverFailed: Number(s?.failed ?? 0),
    });
  }
  return out;
}

// ── the one-line status under a pixel, and a Meta token checked before it is kept ──
export interface PixelStatus { lastAt: number | null; lastEvent: string | null; lastOk: boolean | null; today: number; failedToday: number; late: number; reason: string | null }

/** From capi_log (real sends, not tests) and the custom conversions' «متأخّر» rows. */
export function pixelStatus(p: Row): PixelStatus {
  const last = get('SELECT event_name, sent_at, ok, http_status, error_code FROM capi_log WHERE pixel_row=? AND test=0 ORDER BY id DESC LIMIT 1', p.id);
  const day = today();
  const t = get(`SELECT COALESCE(SUM(okmax),0) ok, COALESCE(SUM(1-okmax),0) bad FROM (SELECT MAX(ok) okmax FROM capi_log WHERE pixel_row=? AND test=0 AND day=? GROUP BY event_id)`, p.id, day)!;
  const late = Number(get(`SELECT COUNT(*) n FROM cc_sends WHERE pixel_row=? AND status='late'`, p.id)!.n);
  const lastFail = Number(t.bad) > 0 || (last && !last.ok) ? get('SELECT http_status, error_code FROM capi_log WHERE pixel_row=? AND test=0 AND ok=0 ORDER BY id DESC LIMIT 1', p.id) : undefined;
  return {
    lastAt: last ? Number(last.sent_at) : null, lastEvent: last?.event_name ?? null, lastOk: last ? !!last.ok : null,
    today: Number(t.ok), failedToday: Number(t.bad), late,
    reason: lastFail ? SHORT_REASON[failureText({ httpStatus: lastFail.http_status, errorCode: lastFail.error_code }).code] : null,
  };
}

/**
 * Asks Meta whether this token may use this pixel (or Dataset): `GET /{id}?fields=id,name` with the token as a Bearer
 * header (never in the address). The token is never logged; Meta's message is returned scrubbed of it.
 */
export async function verifyMetaToken(target: string, token: string): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  try {
    const r = await fetch(`${config.metaGraphBase}/${encodeURIComponent(target)}?fields=id,name`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    const text = (await r.text()).slice(0, 2000);
    let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (r.ok && j && !j.error) return { ok: true, name: typeof j.name === 'string' ? j.name.slice(0, 80) : target };
    const f = failureText({ httpStatus: r.status, errorCode: typeof j?.error?.code === 'number' ? j.error.code : null });
    const meta = j?.error?.message ? ` (${scrub(String(j.error.message), token)})` : '';
    return { ok: false, error: `ميتا ما قبلت الرمز: ${SHORT_REASON[f.code]}${meta}. ما انحفظ شي — تأكد إنك عامل الرمز من نفس البكسل بمدير الأحداث.` };
  } catch {
    return { ok: false, error: 'ما قدرنا نوصل لميتا للتحقق من الرمز. ما انحفظ شي — جرّب كمان شوي.' };
  }
}
