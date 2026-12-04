// Abandoned carts into the OMS (contracts/oms-lp.v1.md §9): sent once the visitor has been quiet,
// sent again only if they edited, and marked recovered when their order came after all.
// Every call is idempotent on the OMS side, so a retry never makes a second cart.
import { all, run, type Row } from './db.ts';
import { decrypt } from './secrets.ts';
import { config } from './config.ts';
import { omsFor, OmsDown, OmsRejected, showsHidden } from './oms.ts';
import { rowStore } from './stores.ts';
import { omsAttribution, type OmsAttribution } from '../shared/attribution.ts';

export const quietMs = () => Number(process.env.ZP_LEAD_QUIET_MS ?? 15 * 60_000);
const backoff = (n: number) => Math.min(6 * 3600_000, 60_000 * 2 ** Math.min(n, 12));
const why = (e: unknown) => (e instanceof OmsRejected ? `${e.status}: ${e.body.error}` : e instanceof Error ? e.message : 'unknown').slice(0, 300);

/** A 400 is the OMS saying "this cart is wrong": it is not sent again until the visitor changes it. */
function failed(l: Row, e: unknown, recovering: boolean) {
  const attempts = l.oms_attempts + 1;
  const final = e instanceof OmsRejected && e.status === 400;
  run(`UPDATE leads SET oms_attempts=?, oms_next_at=?, oms_error=?${final ? (recovering ? ', oms_recovered_at=?' : ', oms_synced_at=updated_at') : ''} WHERE id=?`,
    attempts, Date.now() + backoff(attempts), why(e), ...(final && recovering ? [Date.now()] : []), l.id);
}

/**
 * On start, carts still waiting out a retry delay go on the next tick. A release is usually
 * what fixed the failure (the OMS side shipping, a key put right), so waiting up to six hours
 * more helps nobody. Carts the OMS refused outright (400) are already marked and stay put.
 */
export function retryCartsNow(): number {
  return Number(run(`UPDATE leads SET oms_next_at=0 WHERE oms_next_at>0 AND (
      (recovered_at IS NULL AND (oms_synced_at IS NULL OR oms_synced_at<updated_at))
      OR (recovered_at IS NOT NULL AND oms_synced_at IS NOT NULL AND oms_recovered_at IS NULL))`).changes);
}

export async function drainCarts(limit = 25): Promise<number> {
  const now = Date.now();
  let sent = 0;
  const due = all(`SELECT l.*, p.name page_name, p.slug, p.product_id, p.show_hidden_offers FROM leads l JOIN pages p ON p.id=l.page_id
    WHERE l.status='new' AND l.recovered_at IS NULL AND l.updated_at<? AND (l.oms_synced_at IS NULL OR l.oms_synced_at<l.updated_at) AND l.oms_next_at<=?
    ORDER BY l.updated_at LIMIT ?`, now - quietMs(), now, limit);
  for (const l of due) {
    // The cart's store (its page's): its token; and its country, the one it is stamped with in the OMS.
    const oms = omsFor(rowStore(l)), cc = oms.country;
    const product = l.product_id ? await oms.product(l.product_id, showsHidden(l)).catch(() => null) : null;
    let name = '', phone = '';
    try { name = decrypt(l.name_enc); phone = decrypt(l.phone_enc); } catch { continue; }
    // The same optional object an order carries (contract «pages.abandoned-cart-with-attribution»), cleaned again on the way out.
    let attribution: OmsAttribution = {};
    try { attribution = omsAttribution(JSON.parse(l.attribution ?? '{}')); } catch { /* a cart with no ad */ }
    try {
      await oms.putCart({
        ...(Object.keys(attribution).length ? { attribution } : {}),
        externalId: l.id, landingPageId: l.page_id, landingPageName: l.page_name, landingPageUrl: `${config.publicBase}/lp/${l.slug}`,
        productId: l.product_id ?? null, productName: product?.name ?? '', customerName: name, phone, city: l.city ?? '',
        country: product?.country || cc, firstSeenAt: new Date(l.created_at).toISOString(), lastSeenAt: new Date(l.updated_at).toISOString(),
      }, `cart:${l.id}:${l.updated_at}`);
      run('UPDATE leads SET oms_synced_at=?, oms_attempts=0, oms_next_at=0, oms_error=NULL WHERE id=?', l.updated_at, l.id);
      sent++;
    } catch (e) {
      if (!(e instanceof OmsRejected) && !(e instanceof OmsDown)) throw e;
      failed(l, e, false);
    }
  }
  // A cart the OMS already holds, whose order came after: tell the OMS it was recovered.
  for (const l of all(`SELECT * FROM leads WHERE recovered_at IS NOT NULL AND oms_synced_at IS NOT NULL AND oms_recovered_at IS NULL AND oms_next_at<=? LIMIT ?`, now, limit)) {
    try {
      await omsFor(rowStore(l)).cartRecovered(l.id, l.recovered_order || null, `cart-recovered:${l.id}`);
      run('UPDATE leads SET oms_recovered_at=?, oms_attempts=0, oms_next_at=0, oms_error=NULL WHERE id=?', Date.now(), l.id);
      sent++;
    } catch (e) {
      // The OMS no longer has it (cleaned up on its side): nothing left to mark.
      if (e instanceof OmsRejected && e.status === 404) { run('UPDATE leads SET oms_recovered_at=? WHERE id=?', Date.now(), l.id); continue; }
      if (!(e instanceof OmsRejected) && !(e instanceof OmsDown)) throw e;
      failed(l, e, true);
    }
  }
  return sent;
}

/** The visitor ordered after all: a cart not yet in the OMS simply goes; one already there is marked recovered. */
export function cartBecameOrder(pageId: string, sessionKey: string, phoneHash: string, orderNumber: string | null) {
  run(`UPDATE leads SET status='closed', recovered_at=?, recovered_order=?, oms_next_at=0 WHERE page_id=? AND (session_key=? OR phone_hash=?) AND oms_synced_at IS NOT NULL AND recovered_at IS NULL`,
    Date.now(), orderNumber, pageId, sessionKey, phoneHash);
  run('DELETE FROM leads WHERE page_id=? AND (session_key=? OR phone_hash=?) AND oms_synced_at IS NULL', pageId, sessionKey, phoneHash);
}
