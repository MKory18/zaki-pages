import { promises as dns } from 'node:dns';
import { all, audit, bumpSource, bumpStats, get, run, today, tx, uid, type Row } from './db.ts';
import { drainTelegram } from './telegram.ts';
import { drainCarts, retryCartsNow } from './carts.ts';
import { drainChatRelay, pullStaffUpdates, retryChatRelayNow } from './chat-inbox.ts';
import { config } from './config.ts';
import { decrypt, domainToken, encrypt, sha256 } from './secrets.ts';
import { invalidate, omsFor, OmsDown, OmsRejected } from './oms.ts';
import { fingerprint, omsToken } from './oms-token.ts';
import { storeOfPage, storeOrDefault } from './stores.ts';
import { contentSchema, type PageContent } from '../shared/sections.ts';
import { phoneForMatching } from '../shared/phone-rules.ts';
import type { OmsOrderCreated, OmsOrderInput } from '../shared/oms-types.ts';
import type { PublicPixel } from './render/page.ts';
import { GOOGLE_EVENT, SNAP_EVENT, TIKTOK_EVENT } from '../shared/pixel-events.ts';
import { compressNow, drainImages } from './images.ts';
import { capiIp, logCapi, metaOutcome, metaUserData, networkOutcome, scrub, type Outcome } from './capi.ts';
import { omsStatusMoment, pixelCovers, publicPixelOf } from '../shared/pixel-scope.ts';
import { ccOnForPage, drainCustomConversions, enqueueCustom, firstMetaPixel } from './custom-conversions.ts';

// ── page HTML cache ─────────────────────────────────────────────────────
export const pageCache = new Map<string, { html: string; etag: string; at: number }>();
export const purgePage = (pageId?: string) => {
  if (!pageId) return pageCache.clear();
  for (const k of pageCache.keys()) if (k.startsWith(`${pageId}:`)) pageCache.delete(k);
};

// ── publishing ──────────────────────────────────────────────────────────
export function parseStored(json: string): PageContent {
  const raw = JSON.parse(json);
  const r = contentSchema.safeParse(raw);
  return r.success ? r.data : (raw as PageContent);
}

export function publishPage(pageRow: Row, byEmail: string): void {
  tx(() => {
    const n = (get('SELECT COALESCE(MAX(n),0) n FROM page_versions WHERE page_id=?', pageRow.id)!.n as number) + 1;
    const now = Date.now();
    run('INSERT INTO page_versions(id,page_id,n,content,by_email,created_at) VALUES(?,?,?,?,?,?)', uid(), pageRow.id, n, pageRow.draft, byEmail, now);
    run(`UPDATE pages SET live=draft, status='published', published_at=?, publish_at=NULL, updated_at=? WHERE id=?`, now, now, pageRow.id);
    run('DELETE FROM page_versions WHERE page_id=? AND n<=?', pageRow.id, n - 50);
    audit(pageRow.workspace_id, byEmail, 'page.publish', pageRow.id, { version: n });
  });
  purgePage(pageRow.id);
}

export function runScheduledPublishes(): number {
  const due = all(`SELECT * FROM pages WHERE publish_at IS NOT NULL AND publish_at<=?`, Date.now());
  for (const p of due) publishPage(p, 'scheduler');
  return due.length;
}

// ── pixels for a page ───────────────────────────────────────────────────
/** The page as a pixel's scope sees it: its kind, and its product's country when the caller knows it. */
export const scopePage = (pageId: string, country?: string | null) => {
  const row = get('SELECT kind, store_id, country FROM pages WHERE id=?', pageId);
  return { id: pageId, kind: (row?.kind as string | undefined) ?? 'landing', country: country ?? null, store: storeOfPage(row) };
};

/** `country`: the page's product country (the OMS's), for pixels scoped to a country; unknown → those pixels stay off. */
export function pixelsForPage(workspaceId: string, pageId: string, country?: string | null): PublicPixel[] {
  const page = scopePage(pageId, country);
  return all('SELECT * FROM pixels WHERE workspace_id=? AND enabled=1 ORDER BY created_at', workspaceId)
    .filter((p) => pixelCovers(p, page))
    .map((p) => publicPixelOf(p as Parameters<typeof publicPixelOf>[0]));
}

// ── order pipeline ──────────────────────────────────────────────────────
export interface PlaceInput {
  page: Row; variant: string; idem: string; input: OmsOrderInput;
  match: MatchInput | string; // a string is a match already hashed, when a held order is released
  country: string;
  source: string;
  test?: boolean;
  dedupe?: string;
  dedupeWindowMs?: number;
}
export interface MatchInput { phone: string; city: string; country: string; ip: string; ua: string; name: string; fbp?: string; fbc?: string; ttclid?: string; ttp?: string; sccid?: string; scid?: string; ga?: string }
export interface HeldReceipt { success: true; held: 'test' | 'duplicate' }
export type PlaceResult =
  | { kind: 'sent'; receipt: OmsOrderCreated & { eventId: string } }
  | { kind: 'queued'; ref: string }
  | { kind: 'in_flight' }
  | { kind: 'held'; receipt: HeldReceipt }
  | { kind: 'rejected'; status: number; body: { error: string; fieldErrors?: Record<string, string> } };

function hashedMatch(m: MatchInput) {
  const parts = m.name.trim().toLowerCase().split(/\s+/);
  const e164 = phoneForMatching(m.phone, m.country);
  return JSON.stringify({
    ph: sha256(e164), pht: sha256(`+${e164}`),
    fn: sha256(parts[0] ?? ''), ln: parts.length > 1 ? sha256(parts.at(-1)!) : undefined,
    ct: sha256(m.city.trim().toLowerCase()),
    country: sha256(m.country.toLowerCase()),
    ip: m.ip === 'local' ? undefined : m.ip, ua: m.ua.slice(0, 300), fbp: m.fbp, fbc: m.fbc,
    ttclid: m.ttclid, ttp: m.ttp, sccid: m.sccid, scid: m.scid, ga: m.ga,
  });
}

function holdOrder(p: PlaceInput, kind: HeldReceipt['held'], matchJson: string): PlaceResult {
  run(`INSERT INTO held_orders(id,workspace_id,page_id,variant,kind,idem,payload,country,match,attribution,dedupe,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    uid(), p.page.workspace_id, p.page.id, p.variant, kind, p.idem, encrypt(JSON.stringify(p.input)), p.country, matchJson, JSON.stringify(p.input.attribution ?? {}), p.dedupe ?? null, Date.now());
  return { kind: 'held', receipt: { success: true, held: kind } };
}

/** A person decided a held duplicate is a real order: it now goes the normal way, skipping only the check that held it. */
export async function releaseHeld(h: Row): Promise<PlaceResult> {
  const input = JSON.parse(decrypt(h.payload)) as OmsOrderInput;
  const page = get('SELECT * FROM pages WHERE id=?', h.page_id)!;
  const result = await placeOrder({ page, variant: h.variant, idem: `${h.idem}:released`, input, match: h.match, country: h.country, source: input.attribution?.utm_source ?? '', dedupe: h.dedupe ?? undefined });
  if (result.kind === 'sent' || result.kind === 'queued') run('DELETE FROM held_orders WHERE id=?', h.id);
  return result;
}

/** An order placed before event ids were chosen up front keeps the id it always had: its number. */
const legacyEventId = (orderNumber: string) => `${orderNumber}:Purchase`;

function recordSent(orderId: string, page: Row, variant: string, source: string, r: OmsOrderCreated) {
  const eventId = (get('SELECT event_id FROM orders WHERE id=?', orderId)?.event_id as string | null) ?? legacyEventId(r.orderNumber);
  const receipt = { ...r, eventId };
  tx(() => {
    // Customer data is dropped the moment the OMS owns the order.
    run(`UPDATE orders SET status='sent', payload=NULL, receipt=?, order_number=?, total=?, currency=?, next_at=NULL, last_error=NULL WHERE id=?`,
      JSON.stringify(receipt), r.orderNumber, r.total, r.currency, orderId);
    bumpStats(page.id, variant, 'orders', r.total);
    bumpSource(page.id, source, 'orders');
  });
  enqueueConversions(orderId, 'created', r.total, r.currency);
  // «التحويلات المخصّصة» at «عبّأ النموذج وأرسله»: the order exists in the OMS now.
  enqueueCustom(orderId, 'submit', r.total, r.currency);
  return receipt;
}

/**
 * What the OMS needs to send its own matching server events for this order (contract §4, «بيانات المطابقة»): optional
 * top-level keys, additive — an older OMS drops keys it does not know. No name, phone or address here (those are the
 * order's own fields). `cc_sender: "pages"` only when this page's custom conversions are on: Pages sends them, so the
 * OMS skips its own custom conversion for this order.
 */
function matchingFields(p: PlaceInput, matchJson: string, eventId: string): Partial<OmsOrderInput> {
  // client_ip is not sent: the OMS ignores it (its contract), so the visitor's address stays here.
  const m = JSON.parse(matchJson) as { fbp?: string; fbc?: string };
  const a = p.input.attribution ?? {};
  const page = scopePage(p.page.id, p.country);
  const out: Partial<OmsOrderInput> = {
    browser_event_id: eventId, event_source_url: `${config.publicBase}/lp/${p.page.slug}`, page_id: p.page.id, page_slug: p.page.slug,
  };
  if (m.fbp) out.fbp = m.fbp;
  if (m.fbc) out.fbc = m.fbc;
  const pixel = firstMetaPixel(p.page.workspace_id, page);
  if (pixel) out.pixel_id = pixel;
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ad_id', 'ad_name'] as const) if (a[k]) out[k] = a[k];
  if (ccOnForPage(p.page.workspace_id, page)) out.cc_sender = 'pages';
  return out;
}

export async function placeOrder(p: PlaceInput): Promise<PlaceResult> {
  const held = get('SELECT kind FROM held_orders WHERE idem=?', p.idem);
  if (held) return { kind: 'held', receipt: { success: true, held: held.kind } };
  const existing = get('SELECT * FROM orders WHERE idem=?', p.idem);
  if (existing) {
    if (existing.status === 'sent') return { kind: 'sent', receipt: JSON.parse(existing.receipt) };
    if (existing.status === 'queued') return { kind: 'queued', ref: existing.id };
    if (existing.status === 'sending') return { kind: 'in_flight' };
    if (existing.status === 'rejected') run('DELETE FROM orders WHERE id=?', existing.id); // a fixed retry is a new attempt
  }
  const matchJson = typeof p.match === 'string' ? p.match : hashedMatch(p.match);
  if (p.test) return holdOrder(p, 'test', matchJson);
  if (p.dedupe && p.dedupeWindowMs && get(`SELECT 1 x FROM orders WHERE dedupe=? AND created_at>? AND status IN ('sent','queued','sending')`, p.dedupe, Date.now() - p.dedupeWindowMs)) return holdOrder(p, 'duplicate', matchJson);
  const id = uid();
  // The Purchase event id is chosen BEFORE the push, so the OMS is told it with the order (contract §4): the browser
  // pixel and every server conversion use this same id. The visitor's browser goes too, as Meta reads it.
  const eventId = `ev-${uid()}`;
  const ua = (JSON.parse(matchJson) as { ua?: string }).ua;
  const input: OmsOrderInput = { ...p.input, event_id: eventId, ...(ua ? { client_user_agent: ua } : {}), ...matchingFields(p, matchJson, eventId) };
  // The page's store picks the token; the key it first went with is remembered for its retries.
  const cc = storeOfPage(p.page), key = fingerprint(omsToken(cc).token);
  run(`INSERT INTO orders(id,workspace_id,page_id,variant,idem,status,payload,country,match,attribution,dedupe,event_id,oms_key,created_at)
       VALUES(?,?,?,?,?,'sending',?,?,?,?,?,?,?,?)`, id, p.page.workspace_id, p.page.id, p.variant, p.idem,
    encrypt(JSON.stringify(input)), p.country, matchJson, JSON.stringify(p.input.attribution ?? {}), p.dedupe ?? null, eventId, key || null, Date.now());
  try {
    const r = await omsFor(cc, key).createOrder(input, p.idem);
    return { kind: 'sent', receipt: recordSent(id, p.page, p.variant, p.source, r) };
  } catch (e) {
    if (e instanceof OmsRejected) {
      run(`UPDATE orders SET status='rejected', payload=NULL, last_error=? WHERE id=?`, e.body.error, id);
      return { kind: 'rejected', status: e.status, body: e.body };
    }
    run(`UPDATE orders SET status='queued', attempts=1, next_at=?, last_error=? WHERE id=?`, Date.now() + Math.min(30_000, config.jobMs * 3), String(e), id);
    return { kind: 'queued', ref: id };
  }
}

const OUTBOX_BACKOFF = [30, 60, 120, 300, 600, 1800, 3600, 3600, 3600, 7200, 14400];

export async function drainOutbox(): Promise<number> {
  const due = all(`SELECT o.*, p.slug, COALESCE(NULLIF(p.store_id,''),p.country) page_store FROM orders o JOIN pages p ON p.id=o.page_id WHERE o.status='queued' AND o.next_at<=? ORDER BY o.next_at LIMIT 25`, Date.now());
  let done = 0;
  // An OMS that is down for one store's key is not hammered again this tick; another store's orders still go.
  const down = new Set<string>();
  for (const o of due) {
    const cc = storeOrDefault(o.page_store);
    if (down.has(cc)) continue;
    try {
      const input = JSON.parse(decrypt(o.payload)) as OmsOrderInput;
      // The page's store, and the same key the order first went with while it is still held (the OMS's idempotency is per key).
      const r = await omsFor(cc, o.oms_key).createOrder(input, o.idem);
      const page = get('SELECT * FROM pages WHERE id=?', o.page_id)!;
      recordSent(o.id, page, o.variant, input.attribution?.utm_source ?? '', r);
      done++;
    } catch (e) {
      if (e instanceof OmsRejected) { run(`UPDATE orders SET status='rejected', payload=NULL, last_error=? WHERE id=?`, e.body.error, o.id); continue; }
      const attempts = o.attempts + 1;
      if (attempts > OUTBOX_BACKOFF.length) { run(`UPDATE orders SET status='dead', attempts=?, last_error=? WHERE id=?`, attempts, String(e), o.id); continue; }
      run(`UPDATE orders SET attempts=?, next_at=?, last_error=? WHERE id=?`, attempts, Date.now() + Math.min(OUTBOX_BACKOFF[attempts - 1] * 1000, config.jobMs * 3 * 2 ** attempts), String(e), o.id);
      if (e instanceof OmsDown) down.add(cc); // no point hammering a dead OMS this tick
    }
  }
  return done;
}

// ── server conversions, all four platforms ──────────────────────────────
export function enqueueConversions(orderId: string, trigger: 'created' | 'confirmed' | 'delivered', value: number, currency: string) {
  const o = get('SELECT * FROM orders WHERE id=?', orderId);
  if (!o?.order_number) return;
  const page = scopePage(o.page_id, o.country);
  const pixels = all(`SELECT * FROM pixels WHERE workspace_id=? AND enabled=1 AND capi_token IS NOT NULL AND capi_on=?`, o.workspace_id, trigger)
    .filter((p) => pixelCovers(p, page));
  for (const p of pixels) {
    // One id per order, the same one the browser sends, so each platform merges the two instead of counting twice.
    const eventId = o.event_id ?? legacyEventId(o.order_number);
    run(`INSERT OR IGNORE INTO conversions(id,order_id,pixel_row,event_name,event_id,event_time,value,currency,next_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      uid(), orderId, p.id, p.order_event, eventId, Math.floor(Date.now() / 1000), value, currency, Date.now());
  }
}

const CAPI_BACKOFF = [60, 300, 1800, 7200, 21600];

function conversionRequest(c: Row, match: Record<string, string | undefined>, sourceUrl: string): { url: string; body: unknown; headers?: Record<string, string> } {
  const token = decrypt(c.capi_token);
  // A visitor's IPv6 is stored as its /64 network: sent as that network's address, which the platforms can read.
  const m: Record<string, string | undefined> = { ...match, ip: capiIp(match.ip) };
  if (c.platform === 'TIKTOK') {
    return {
      url: `${config.tiktokEventsBase}/event/track/`, headers: { 'Access-Token': token },
      body: {
        event_source: 'web', event_source_id: c.pixel_id, ...(c.capi_test_code ? { test_event_code: c.capi_test_code } : {}),
        data: [{ event: TIKTOK_EVENT[c.event_name], event_time: c.event_time, event_id: c.event_id, user: { phone: m.pht, ttclid: m.ttclid, ttp: m.ttp, ip: m.ip, user_agent: m.ua }, properties: { value: c.value, currency: c.currency, content_type: 'product', order_id: c.order_number }, page: { url: sourceUrl } }],
      },
    };
  }
  if (c.platform === 'SNAPCHAT') {
    return {
      url: `${config.snapEventsBase}/${c.pixel_id}/events?access_token=${encodeURIComponent(token)}`,
      body: { data: [{ event_name: SNAP_EVENT[c.event_name], event_time: c.event_time, event_id: c.event_id, action_source: 'WEB', event_source_url: sourceUrl, user_data: { ph: [m.ph], client_ip_address: m.ip, client_user_agent: m.ua, sc_click_id: m.sccid, sc_cookie1: m.scid }, custom_data: { value: c.value, currency: c.currency, order_id: c.order_number } }] },
    };
  }
  if (c.platform === 'GOOGLE') {
    const clientId = /^GA\d\.\d\.(.+)$/.exec(m.ga ?? '')?.[1] ?? `${parseInt(sha256(c.event_id).slice(0, 8), 16)}.${c.event_time}`;
    return {
      url: `${config.googleCollectBase}/mp/collect?measurement_id=${encodeURIComponent(c.pixel_id)}&api_secret=${encodeURIComponent(token)}`,
      body: { client_id: clientId, events: [{ name: GOOGLE_EVENT[c.event_name], params: { value: c.value, currency: c.currency, transaction_id: c.order_number } }] },
    };
  }
  return {
    // A Dataset set in «التحويلات المخصّصة» receives the server events; empty = the pixel itself (the same id).
    url: `${config.metaGraphBase}/${c.capi_dataset || c.pixel_id}/events`,
    body: {
      data: [{
        event_name: c.event_name, event_time: c.event_time, event_id: c.event_id, action_source: 'website', event_source_url: sourceUrl,
        user_data: metaUserData(m),
        custom_data: { value: c.value, currency: c.currency, order_id: c.order_number, content_type: 'product', ...(c.product_id ? { content_ids: [c.product_id] } : {}) },
      }],
      access_token: token,
      ...(c.capi_test_code ? { test_event_code: c.capi_test_code } : {}),
    },
  };
}

/** The retry waits as written in production; a test server with a fast job tick waits proportionally less. */
const capiBackoffMs = (attempts: number) => CAPI_BACKOFF[attempts - 1] * 1000 * Math.min(1, config.jobMs / 10_000);

export async function drainConversions(): Promise<number> {
  const due = all(`SELECT c.*, o.match, o.page_id, o.order_number, o.workspace_id, p.platform, p.pixel_id, p.capi_token, p.capi_test_code, p.capi_dataset FROM conversions c JOIN orders o ON o.id=c.order_id JOIN pixels p ON p.id=c.pixel_row WHERE c.status='pending' AND c.next_at<=? LIMIT 50`, Date.now());
  let sent = 0;
  for (const c of due) {
    let token: string | undefined;
    // Every call is logged with what the platform answered: the proof the events reach it (capi.ts).
    const target = { workspaceId: c.workspace_id, pixelRow: c.pixel_row, platform: c.platform, pixelId: c.pixel_id, eventName: c.event_name, eventId: c.event_id, orderId: c.order_id, orderNumber: c.order_number };
    let outcome: Outcome;
    try {
      token = decrypt(c.capi_token);
      const m = JSON.parse(c.match ?? '{}');
      const page = get('SELECT slug, product_id FROM pages WHERE id=?', c.page_id);
      const req = conversionRequest({ ...c, product_id: page?.product_id }, m, `${config.publicBase}/lp/${page?.slug ?? ''}`);
      const r = await fetch(req.url, { method: 'POST', headers: { 'content-type': 'application/json', ...req.headers }, body: JSON.stringify(req.body), signal: AbortSignal.timeout(10_000) });
      const text = (await r.text()).slice(0, 2000);
      if (c.platform === 'META') outcome = metaOutcome(r.status, text, token);
      else {
        // TikTok answers 200 with its own code when it refuses the event.
        let tt: { code?: number; message?: string } = {};
        if (c.platform === 'TIKTOK') { try { tt = JSON.parse(text); } catch { /* not JSON */ } }
        const ok = r.ok && !tt.code;
        outcome = { ok, httpStatus: r.status, eventsReceived: null, fbtraceId: null, errorCode: tt.code ?? null, errorSubcode: null, errorMessage: ok ? null : scrub(`${c.platform} ${r.status}: ${tt.code ? `${tt.code} ${tt.message}` : text}`, token) };
      }
    } catch (e) { outcome = networkOutcome(e, token); }
    logCapi(target, outcome);
    if (outcome.ok) {
      run(`UPDATE conversions SET status='sent', last_error=NULL WHERE id=?`, c.id);
      sent++;
      continue;
    }
    const why = `${c.platform} ${outcome.httpStatus}${outcome.errorCode != null ? ` #${outcome.errorCode}` : ''}: ${outcome.errorMessage ?? ''}`.slice(0, 300);
    const attempts = c.attempts + 1;
    if (attempts > CAPI_BACKOFF.length) run(`UPDATE conversions SET status='failed', attempts=?, last_error=? WHERE id=?`, attempts, why, c.id);
    else run(`UPDATE conversions SET attempts=?, next_at=?, last_error=? WHERE id=?`, attempts, Date.now() + capiBackoffMs(attempts), why, c.id);
  }
  return sent;
}

// ── inbound OMS events ──────────────────────────────────────────────────
const STATE_FIELD: Record<string, 'confirmed' | 'delivered' | 'cancelled' | 'returned'> = {
  'order.confirmed': 'confirmed', 'order.delivered': 'delivered', 'order.cancelled': 'cancelled', 'order.returned': 'returned',
};

export function handleOmsEvent(event: string, data: Record<string, any>): void {
  if (event === 'product.changed' || event === 'offers.changed') {
    invalidate(data.productId);
    purgePage();
    return;
  }
  const number = data.orderNumber as string | undefined;
  const o = number ? get('SELECT * FROM orders WHERE order_number=?', number) : undefined;
  if (!o) return; // an order from another channel
  const field = STATE_FIELD[event];
  if (event === 'order.shipped') { run(`UPDATE orders SET oms_state='shipped' WHERE id=?`, o.id); return; }
  if (!field) return;
  run('UPDATE orders SET oms_state=? WHERE id=?', field, o.id);
  // Counted once per state: the order-status hook (public.ts) may have recorded this one already.
  if (o.oms_state !== field) bumpStats(o.page_id, o.variant, field, 0, today(o.created_at));
  if (field === 'confirmed' || field === 'delivered') {
    enqueueConversions(o.id, field, typeof data.total === 'number' ? data.total : o.total, data.currency ?? o.currency);
  }
  // «التحويلات المخصّصة» at «تأكّد الطلب» / «استلم ودفع»: the adapter alone reads the OMS's event (pixel-scope.ts).
  const moment = omsStatusMoment({ event, data });
  if (moment) enqueueCustom(o.id, moment, typeof data.total === 'number' ? data.total : o.total, typeof data.currency === 'string' ? data.currency : o.currency);
}

// ── custom domains ──────────────────────────────────────────────────────
type Dns = 'ok' | 'missing' | 'unreachable';

async function txtHas(name: string, token: string): Promise<Dns> {
  try {
    const recs = await dns.resolveTxt(name);
    return recs.some((r) => r.join('') === token) ? 'ok' : 'missing';
  } catch (e: any) {
    return e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? 'missing' : 'unreachable';
  }
}

async function pointsHere(host: string): Promise<Dns> {
  if (!config.edgeIpv4 && !config.edgeCname) return 'ok';
  let unreachable = false;
  for (const [fn, want] of [[() => dns.resolve4(host), config.edgeIpv4], [() => dns.resolveCname(host), config.edgeCname]] as const) {
    if (!want) continue;
    try { if ((await fn()).some((v) => v.replace(/\.$/, '') === want)) return 'ok'; }
    catch (e: any) { if (e.code !== 'ENOTFOUND' && e.code !== 'ENODATA') unreachable = true; }
  }
  return unreachable ? 'unreachable' : 'missing';
}

export async function verifyDomain(d: Row): Promise<{ state: Dns; message: string }> {
  const token = domainToken(d.workspace_id, d.host);
  const txt = await txtHas(`_zaki-verify.${d.host}`, token);
  const here = txt === 'ok' ? await pointsHere(d.host) : 'ok';
  const state: Dns = txt !== 'ok' ? txt : here;
  const message = state === 'ok' ? 'النطاق موثّق ويعمل' : state === 'unreachable' ? 'تعذر فحص النطاق الآن، جرّب بعد قليل' :
    txt !== 'ok' ? 'سجل TXT غير موجود بعد' : 'النطاق لا يشير إلى خادم النظام بعد';
  const now = Date.now();
  if (state === 'ok') run('UPDATE domains SET verified_at=COALESCE(verified_at,?), last_checked_at=?, last_result=?, fail_count=0 WHERE id=?', now, now, message, d.id);
  else if (state === 'missing') {
    const fails = d.fail_count + 1;
    // Three misses in a row before un-serving: one DNS blip must not take a live ad page down.
    run('UPDATE domains SET verified_at=CASE WHEN ?>=3 THEN NULL ELSE verified_at END, last_checked_at=?, last_result=?, fail_count=? WHERE id=?', fails, now, message, fails, d.id);
  } else run('UPDATE domains SET last_checked_at=?, last_result=? WHERE id=?', now, message, d.id);
  return { state, message };
}

export async function recheckDomains() {
  for (const d of all('SELECT * FROM domains WHERE verified_at IS NOT NULL')) await verifyDomain(d);
}

// ── jobs ────────────────────────────────────────────────────────────────
export function startJobs() {
  retryCartsNow();
  retryChatRelayNow();
  // The staff's replies from the OMS inbox (§11): read on their own beat, a few seconds apart, so a reply reaches the
  // customer's window quickly whatever the main loop is busy with.
  let pulling = false;
  setInterval(async () => {
    if (pulling) return;
    pulling = true;
    try { await pullStaffUpdates(); } catch (e) { console.error('[chat-inbox] pull', e instanceof Error ? e.message : 'unknown'); }
    finally { pulling = false; }
  }, config.chatPullMs).unref();
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      runScheduledPublishes(); await drainOutbox(); await drainConversions(); await drainCustomConversions(); await drainTelegram(); await drainCarts(); await drainChatRelay();
      if (await drainImages()) purgePage(); // the next visitor gets the compressed photo
    } catch (e) { console.error('[jobs]', e); }
    finally { busy = false; }
  }, config.jobMs).unref();
  setInterval(() => { recheckDomains().catch((e) => console.error('[domains]', e)); }, 6 * 3600_000).unref();
  setInterval(() => { run('DELETE FROM rate_limits WHERE reset_at<?', Date.now()); run('DELETE FROM inbox WHERE received_at<?', Date.now() - 30 * 864e5); run('DELETE FROM sessions WHERE expires_at<?', Date.now()); run('DELETE FROM held_orders WHERE created_at<?', Date.now() - 7 * 864e5); run('DELETE FROM leads WHERE updated_at<?', Date.now() - 30 * 864e5); }, 3600_000).unref();
}
