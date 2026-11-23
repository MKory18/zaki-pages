// «التحويلات المخصّصة»: a server event under the seller's own name, at the moment of the order the seller picked
// (form sent / confirmed / delivered & paid), to the Meta pixel of the order's page. The browser pixel is untouched.
//
// Once only: one cc_sends row per (order, moment, pixel), UNIQUE in the database, whichever door reported the moment.
// An order that reaches its moment more than 7 days after it was placed is recorded «متأخّر» and not sent (Meta's
// attribution window). Nothing personal is stored here: the event is built from the order's hashed match at send time.
import { all, get, run, uid, type Row } from './db.ts';
import { config } from './config.ts';
import { capiIp, metaUserData, postMeta } from './capi.ts';
import { LATE_MS, pixelCovers, type Moment, type ScopePage } from '../shared/pixel-scope.ts';
import { storeOfPage } from './stores.ts';

/** The conversions (and their pixels) that apply to a page at a moment: enabled, Meta, with a server token. */
function conversionsFor(workspaceId: string, page: ScopePage, moment?: Moment): Row[] {
  return all(`SELECT c.id cid, c.event_name, c.moment, p.* FROM custom_conversions c JOIN pixels p ON p.id=c.pixel_row
              WHERE c.workspace_id=? AND c.enabled=1 AND p.enabled=1 AND p.platform='META' AND p.capi_token IS NOT NULL ${moment ? 'AND c.moment=?' : ''}`,
  ...(moment ? [workspaceId, moment] : [workspaceId])).filter((r) => pixelCovers(r, page));
}

/** This page's custom conversions are on: Pages sends them, so the OMS is told to skip its own (cc_sender). */
export const ccOnForPage = (workspaceId: string, page: ScopePage): boolean => conversionsFor(workspaceId, page).length > 0;

/** The first enabled Meta pixel that runs on the page (the order body's pixel_id). */
export function firstMetaPixel(workspaceId: string, page: ScopePage): string | undefined {
  return all(`SELECT * FROM pixels WHERE workspace_id=? AND enabled=1 AND platform='META' ORDER BY created_at`, workspaceId).find((p) => pixelCovers(p, page))?.pixel_id;
}

/**
 * The order reached a moment (`at` = when, ms): one row per applicable conversion, pending — or «متأخّر» when the
 * moment came more than 7 days after the order. A moment already recorded for that pixel is left as it is.
 */
export function enqueueCustom(orderId: string, moment: Moment, value: number | null, currency: string | null, at = Date.now()): number {
  const o = get('SELECT * FROM orders WHERE id=?', orderId);
  if (!o?.order_number) return 0;
  const row = get('SELECT kind, store_id, country FROM pages WHERE id=?', o.page_id);
  const page = { id: o.page_id, kind: (row?.kind as string | undefined) ?? 'landing', country: o.country ?? null, store: storeOfPage(row) };
  const late = at - o.created_at > LATE_MS || Date.now() - at > LATE_MS;
  let n = 0;
  for (const c of conversionsFor(o.workspace_id, page, moment)) {
    n += Number(run(`INSERT OR IGNORE INTO cc_sends(id,workspace_id,conversion_id,order_id,moment,pixel_row,event_name,event_id,event_time,value,currency,status,next_at,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, uid(), o.workspace_id, c.cid, o.id, moment, c.id, c.event_name, `cc-${uid()}`, Math.floor(at / 1000),
      value ?? o.total ?? null, currency ?? o.currency ?? null, late ? 'late' : 'pending', Date.now(), Date.now()).changes);
  }
  return n;
}

const BACKOFF = [60, 300, 1800, 7200, 21600];
const backoffMs = (attempts: number) => BACKOFF[attempts - 1] * 1000 * Math.min(1, config.jobMs / 10_000);

export async function drainCustomConversions(): Promise<number> {
  const due = all(`SELECT s.*, o.match, o.page_id, o.order_number, pg.slug, pg.product_id, p.platform, p.pixel_id, p.capi_token, p.capi_test_code, p.capi_dataset, p.workspace_id pws, p.id pid
    FROM cc_sends s JOIN orders o ON o.id=s.order_id JOIN pixels p ON p.id=s.pixel_row LEFT JOIN pages pg ON pg.id=o.page_id
    WHERE s.status='pending' AND s.next_at<=? LIMIT 50`, Date.now());
  let sent = 0;
  for (const s of due) {
    // A retry that drags past Meta's window is not sent either.
    if (Date.now() / 1000 - s.event_time > LATE_MS / 1000) { run(`UPDATE cc_sends SET status='late' WHERE id=?`, s.id); continue; }
    const m = JSON.parse(s.match ?? '{}') as Record<string, string | undefined>;
    const px = { id: s.pid, workspace_id: s.pws, platform: s.platform, pixel_id: s.pixel_id, capi_token: s.capi_token, capi_dataset: s.capi_dataset };
    const o = await postMeta(px, [{
      event_name: s.event_name, event_time: s.event_time, event_id: s.event_id, action_source: 'website', event_source_url: `${config.publicBase}/lp/${s.slug ?? ''}`,
      user_data: metaUserData({ ...m, ip: capiIp(m.ip) }),
      custom_data: { ...(s.value != null ? { value: s.value, currency: s.currency } : {}), order_id: s.order_number, content_type: 'product', ...(s.product_id ? { content_ids: [s.product_id] } : {}) },
    }], { eventName: s.event_name, eventId: s.event_id, orderId: s.order_id, orderNumber: s.order_number }, s.capi_test_code);
    if (o.ok) { run(`UPDATE cc_sends SET status='sent', sent_at=?, last_error=NULL WHERE id=?`, Date.now(), s.id); sent++; continue; }
    const attempts = s.attempts + 1;
    const why = `${o.httpStatus}${o.errorCode != null ? ` #${o.errorCode}` : ''}: ${o.errorMessage ?? ''}`.slice(0, 300);
    if (attempts > BACKOFF.length) run(`UPDATE cc_sends SET status='failed', attempts=?, last_error=? WHERE id=?`, attempts, why, s.id);
    else run(`UPDATE cc_sends SET attempts=?, next_at=?, last_error=? WHERE id=?`, attempts, Date.now() + backoffMs(attempts), why, s.id);
  }
  return sent;
}

/** Sent / waiting / failed / late, per conversion, for the card. */
export function conversionStats(conversionId: string) {
  const r = Object.fromEntries(all('SELECT status, COUNT(*) n FROM cc_sends WHERE conversion_id=? GROUP BY status', conversionId).map((x) => [x.status, Number(x.n)]));
  return { sent: r.sent ?? 0, pending: r.pending ?? 0, failed: r.failed ?? 0, late: r.late ?? 0 };
}
