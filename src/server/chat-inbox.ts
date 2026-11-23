// «رسائل اللاندينج» (contracts/oms-lp.v1.md §11): every conversation of the chat assistant goes to the OMS inbox, line by
// line from the first one, and what the staff answer there comes back to the customer's chat window.
//
//   · Out: each shown line (the customer's and the assistant's words, never a tool call) is relayed right after it is
//     written, without waiting: the customer's chat never waits on the OMS. A relay that fails is retried by the jobs
//     loop with a growing delay. The OMS keeps every line once (by its id here), so a retry never doubles anything.
//   · Back: the OMS's updates (a staff reply, the bot paused or given back) are read every few seconds while any
//     conversation is recent, applied in order, and the cursor kept. A staff reply is stored as a line of the
//     conversation (shown to the customer as «فريق الدعم», a note for the model), and while the staff hold the
//     conversation the assistant says nothing (chat.ts asks `staff_paused` before the model).
//   · An OMS without these doors (an older release) answers 404: both directions then rest for ten minutes and try again,
//     quietly. Nothing is lost: the lines wait here until the OMS has the door.
//
// Nothing here logs a message's text or a phone.
import { all, get, run, type Row } from './db.ts';
import { config } from './config.ts';
import { chatUpdatesWith, omsFor, OmsDown, OmsRejected } from './oms.ts';
import { legacyCountry } from './countries.ts';
import { allStores, rowStore } from './stores.ts';
import { omsToken, retiredTokens, tokenFor } from './oms-token.ts';
import type { OmsChatUpdate } from '../shared/oms-types.ts';
import { relayBody, type RelayLine, type RelayPage, type RelaySession } from '../shared/chat-relay.ts';

/** Conversations quieter than this are not relayed any more, nor is the OMS asked about them. */
export const RECENT_MS = 48 * 3600_000;
/** Lines per relay; the rest follow straight after. */
export const RELAY_BATCH = 100;
/** An OMS that has no such door is asked again after this long. */
export const NO_DOOR_PAUSE_MS = Number(process.env.ZP_CHAT_NO_DOOR_MS ?? 10 * 60_000);
/** 5 s, 10 s, 20 s … up to five minutes: a conversation is live, so the first retries come quickly. */
const backoff = (n: number) => Math.min(5 * 60_000, 5_000 * 2 ** Math.min(Math.max(n - 1, 0), 8));
const why = (e: unknown) => (e instanceof OmsRejected ? `${e.status}: ${e.body.error}` : e instanceof Error ? e.message : 'unknown').slice(0, 300);

/** What the model reads when a person from the team answered the customer, and when the conversation comes back to it. */
export const STAFF_NOTE = (text: string) => `موظفة من فريق الدعم ردّت على الزبون بنفسها من نظام الطلبات: «${text}»`;
export const RESUMED_NOTE = 'الفريق رجّعلك هالمحادثة. كمّل مع الزبون بلطف من وين وقفت الموظفة، وما تعيد شي حكته ولا تناقضه.';

const kvGet = (k: string): string | null => get('SELECT v FROM chat_inbox WHERE k=?', k)?.v ?? null;
const kvSet = (k: string, v: string) => run('INSERT INTO chat_inbox(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v);

/** The OMS said it has no such door (404): an older release. */
const missing = (e: unknown) => (e instanceof OmsRejected && e.status === 404) || (e instanceof OmsDown && e.message === 'status 404');
const restingUntil = () => Number(kvGet('no_door_until') ?? 0);
export const omsHasNoInbox = () => restingUntil() > Date.now();
const rest = () => kvSet('no_door_until', String(Date.now() + NO_DOOR_PAUSE_MS));

/** The thread as the OMS shows it: the page, the product, the order once there is one, the customer once they said. */
const threadOf = (s: Row, lines: Row[]) =>
  relayBody(s as RelaySession, get('SELECT id, slug, name, product_id FROM pages WHERE id=?', s.page_id) as RelayPage | undefined, lines as RelayLine[], config.publicBase);

const PENDING = `SELECT id, role, shown, at, images FROM chat_messages WHERE session_id=? AND id>? AND shown IS NOT NULL AND role IN ('user','assistant') AND author IS NULL ORDER BY id LIMIT ?`;

/** One relay of one conversation. True when more lines are waiting behind this batch. */
async function relayOnce(id: string): Promise<boolean> {
  if (omsHasNoInbox()) return false;
  const s = get('SELECT * FROM chat_sessions WHERE id=?', id);
  if (!s || s.sandbox || s.relay_next_at > Date.now()) return false; // a test chat reaches nobody; a failed one waits its turn
  const lines = all(PENDING, s.id, s.relay_upto, RELAY_BATCH);
  if (!lines.length) return false;
  const last = Number(lines.at(-1)!.id);
  // The conversation's store, and the key that opened its thread in the OMS while it is still held: a thread an
  // every-country key opened is not seen by a key bound to one country (or one store).
  const cc = rowStore(s), key = tokenFor(cc, s.oms_key).fp;
  try {
    await omsFor(cc, key).chatRelay(threadOf(s, lines), `chat-relay:${s.id}:${last}`);
    run('UPDATE chat_sessions SET relay_upto=MAX(relay_upto,?), relay_attempts=0, relay_next_at=0, relay_error=NULL, oms_key=COALESCE(oms_key,?) WHERE id=?', last, key || null, s.id);
    return lines.length === RELAY_BATCH;
  } catch (e) {
    if (missing(e)) { rest(); return false; }
    // The OMS read the lines and refused them: sending them again changes nothing. They stay here, and the next ones go.
    if (e instanceof OmsRejected && e.status === 400) {
      run('UPDATE chat_sessions SET relay_upto=MAX(relay_upto,?), relay_attempts=0, relay_next_at=0, relay_error=? WHERE id=?', last, why(e), s.id);
      return false;
    }
    if (!(e instanceof OmsRejected) && !(e instanceof OmsDown)) throw e;
    const n = Number(s.relay_attempts) + 1;
    run('UPDATE chat_sessions SET relay_attempts=?, relay_next_at=?, relay_error=? WHERE id=?', n, Date.now() + backoff(n), why(e), s.id);
    return false;
  }
}

const running = new Set<string>();
const dirty = new Set<string>();

/** Relays a conversation until nothing is waiting. A line written meanwhile is picked up by the same run. */
async function relaySession(id: string) {
  if (running.has(id)) { dirty.add(id); return; }
  running.add(id);
  try {
    let more = true;
    while (more || dirty.has(id)) { dirty.delete(id); more = await relayOnce(id); }
  } finally { running.delete(id); }
}

/** Right after a line is written: relayed in the background. Never throws, never waits. */
export function relaySoon(id: string) {
  setImmediate(() => { relaySession(id).catch((e) => console.error('[chat-inbox] relay', e instanceof Error ? e.message : 'unknown')); });
}

/** The jobs loop: conversations with lines the OMS does not have yet, whose retry delay is over. */
export async function drainChatRelay(limit = 25): Promise<number> {
  if (omsHasNoInbox()) return 0;
  const now = Date.now();
  const due = all(`SELECT s.id FROM chat_sessions s WHERE s.sandbox=0 AND s.relay_next_at<=? AND s.updated_at>? AND EXISTS (
      SELECT 1 FROM chat_messages m WHERE m.session_id=s.id AND m.id>s.relay_upto AND m.shown IS NOT NULL AND m.role IN ('user','assistant') AND m.author IS NULL)
    ORDER BY s.updated_at LIMIT ?`, now, now - RECENT_MS, limit);
  for (const r of due) await relaySession(r.id);
  return due.length;
}

/** On start: conversations waiting out a retry go at once (a release is usually what fixed it). */
export function retryChatRelayNow(): number {
  run(`DELETE FROM chat_inbox WHERE k='no_door_until'`);
  return Number(run('UPDATE chat_sessions SET relay_next_at=0 WHERE relay_next_at>0').changes);
}

/** One update from the OMS, applied to the conversation it names. False when there is nothing here to apply it to. */
export function applyStaffUpdate(u: OmsChatUpdate, store?: string): boolean {
  const s = get('SELECT id, state, staff_paused, country, store_id, page_id FROM chat_sessions WHERE id=? AND sandbox=0', u.sessionId);
  if (!s) return false;
  // A store's key speaks only for that store's conversations.
  if (store && rowStore(s) !== store) return false;
  const now = Date.now();
  if (u.kind === 'paused') {
    run('UPDATE chat_sessions SET staff_paused=1, updated_at=? WHERE id=?', now, s.id);
    return true;
  }
  if (u.kind === 'resumed') {
    if (!s.staff_paused) return true;
    run('UPDATE chat_sessions SET staff_paused=0, updated_at=? WHERE id=?', now, s.id);
    run('INSERT INTO chat_messages(session_id,role,api,shown,quick,cid,at,author) VALUES(?,?,?,?,?,?,?,?)',
      s.id, 'system', JSON.stringify({ role: 'system', content: RESUMED_NOTE }), null, null, `oms:${u.id}`, now, 'staff');
    return true;
  }
  const text = (u.text ?? '').trim().slice(0, 2000);
  if (!text) return false;
  const at = Date.parse(u.at);
  try {
    run('INSERT INTO chat_messages(session_id,role,api,shown,quick,cid,at,author) VALUES(?,?,?,?,?,?,?,?)',
      s.id, 'system', JSON.stringify({ role: 'system', content: STAFF_NOTE(text) }), text, null, `oms:${u.id}`, Number.isNaN(at) ? now : Math.min(at, now), 'staff');
  } catch { return false; } // already here
  // A person is talking to the customer: the assistant stays silent, and a conversation it had closed opens again.
  run(`UPDATE chat_sessions SET staff_paused=1, blocked_at=0, offtopic=0, state=CASE WHEN state='CLOSED' THEN 'WAITING_FOR_CUSTOMER' ELSE state END, updated_at=? WHERE id=?`, now, s.id);
  return true;
}

let pulling = false;

/**
 * Who to ask: each country's key (bound to it), then the retired keys still held (an every-country key that was
 * replaced still sees the threads it opened). One key asked once, whatever countries share it. Each key reads behind
 * its own cursor; the legacy country keeps the cursor kept before countries.
 */
export function pollers(): { token: string; country: string | null; cursorKey: string }[] {
  const out: { token: string; country: string | null; cursorKey: string }[] = [];
  const seen = new Set<string>();
  // Each store's key (a country's main store has the country's code as its id: its cursor is the country's, unchanged).
  for (const { id: cc } of allStores()) {
    const { token } = omsToken(cc);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push({ token, country: cc, cursorKey: cc === legacyCountry() ? 'cursor' : `cursor:${cc}` });
  }
  for (const r of retiredTokens()) {
    if (seen.has(r.token)) continue;
    // Only while a recent conversation's thread was opened with it: when those are over, it is not asked again.
    if (!get('SELECT 1 x FROM chat_sessions WHERE oms_key=? AND sandbox=0 AND updated_at>? LIMIT 1', r.fp, Date.now() - RECENT_MS)) continue;
    seen.add(r.token);
    // Starts where its country's reader was: what came before was already read.
    const key = `cursor:r:${r.fp}`;
    if (kvGet(key) === null) kvSet(key, kvGet(r.country === legacyCountry() ? 'cursor' : `cursor:${r.country}`) ?? '0');
    out.push({ token: r.token, country: null, cursorKey: key });
  }
  return out;
}

/** Reads what the staff did since each key's cursor and applies it, while some conversation is recent. Returns how many applied. */
export async function pullStaffUpdates(): Promise<number> {
  if (pulling || omsHasNoInbox()) return 0;
  if (!get('SELECT 1 x FROM chat_sessions WHERE sandbox=0 AND updated_at>? LIMIT 1', Date.now() - RECENT_MS)) return 0;
  pulling = true;
  let applied = 0;
  try {
    for (const p of pollers()) {
      for (let page = 0; page < 10; page++) {
        let r: Awaited<ReturnType<typeof chatUpdatesWith>>;
        try { r = await chatUpdatesWith(p.token, kvGet(p.cursorKey) ?? '0'); } catch (e) { if (missing(e)) { rest(); return applied; } break; }
        // A bound key: only its country's conversations. A retired every-country key: the threads it opened, any country.
        for (const u of r.updates ?? []) if (applyStaffUpdate(u, p.country ?? undefined)) applied++;
        if (typeof r.cursor === 'string' && /^\d{1,18}$/.test(r.cursor)) kvSet(p.cursorKey, r.cursor);
        if (!r.more) break;
      }
    }
    return applied;
  } finally { pulling = false; }
}
