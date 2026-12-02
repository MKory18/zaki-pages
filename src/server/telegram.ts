// New orders to a Telegram group, into one topic if the group has topics.
// The bot token is stored encrypted and never leaves the server; messages wait in an outbox and are retried.
//
// Each store has its own bot, group and topic (the owner, 02/12: «كل متجر له بوت تلجرام مستقل» — a Jordan landing's order
// had reached the Syrian store's group). A store with none sends nothing: it never borrows another store's bot.
import { all, db, get, run, uid, type Row } from './db.ts';
import { config } from './config.ts';
import { decrypt } from './secrets.ts';
import { defaultCountry } from './countries.ts';

db.exec(`CREATE TABLE IF NOT EXISTS telegram (workspace_id TEXT PRIMARY KEY, token_enc TEXT, bot TEXT NOT NULL DEFAULT '', chat_id TEXT NOT NULL DEFAULT '', chat_title TEXT NOT NULL DEFAULT '', thread_id INTEGER, thread_name TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0, customer INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS telegram_store (workspace_id TEXT NOT NULL, store_id TEXT NOT NULL, token_enc TEXT, bot TEXT NOT NULL DEFAULT '', chat_id TEXT NOT NULL DEFAULT '', chat_title TEXT NOT NULL DEFAULT '', thread_id INTEGER, thread_name TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0, customer INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, PRIMARY KEY(workspace_id, store_id));
CREATE TABLE IF NOT EXISTS telegram_outbox (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tg_due ON telegram_outbox(status, next_at);`);
if (!all(`PRAGMA table_info(telegram_outbox)`).some((c) => c.name === 'store_id')) db.exec(`ALTER TABLE telegram_outbox ADD COLUMN store_id TEXT NOT NULL DEFAULT ''`);
// The one bot kept before stores is the default country's main store's — what it served then — and no other store's.
// Moved once: the old row goes, so a store disconnected later is never filled again from it.
for (const r of all('SELECT * FROM telegram')) {
  run(`INSERT OR IGNORE INTO telegram_store(workspace_id,store_id,token_enc,bot,chat_id,chat_title,thread_id,thread_name,enabled,customer,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    r.workspace_id, defaultCountry(), r.token_enc, r.bot, r.chat_id, r.chat_title, r.thread_id, r.thread_name, r.enabled, r.customer, r.updated_at);
  run('DELETE FROM telegram WHERE workspace_id=?', r.workspace_id);
}
/** An outbox row from before stores is the default country's main store's. */
const storeOf = (id: unknown): string => (typeof id === 'string' && id ? id : defaultCountry());

export const TOKEN = /^\d{5,15}:[\w-]{30,60}$/;
export const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export type TgResult<T> = { ok: true; result: T } | { ok: false; description?: string; error_code?: number };
export async function call<T>(token: string, method: string, body?: object): Promise<TgResult<T>> {
  const r = await fetch(`${config.telegramApiBase}/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(12_000),
  });
  return (await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }))) as TgResult<T>;
}
/** Telegram's own words, without anything that could carry the token. */
export const why = (r: { description?: string }) => (r.description ?? 'خطأ غير معروف').replace(/bot\d+:[\w-]+/g, 'bot…').slice(0, 200);

/** One store's bot, group and topic. */
export function settingsOf(ws: string, store: string): Row | undefined { return get('SELECT * FROM telegram_store WHERE workspace_id=? AND store_id=?', ws, storeOf(store)); }
export function tokenOf(row: Row | undefined): string { try { return row?.token_enc ? decrypt(row.token_enc) : ''; } catch { return ''; } }

export interface OrderNote {
  orderNumber?: string; queued?: boolean; at?: number; product: string; offer?: string; total?: number; currency?: string; quantity?: number;
  name: string; phone: string; city: string; address?: string; notes?: string; page: string; source?: string; campaign?: string; country?: string; device?: string; app?: string;
}

/** "2026-11-12 09:29:49" on the sellers' clock (Amman and Damascus share it). */
export function orderTime(t = Date.now(), timeZone = process.env.ZP_TIMEZONE || 'Asia/Amman'): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(t).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** One line per fact, the way the team already reads orders: label, colon, value. */
export function orderMessage(o: OrderNote, withCustomer: boolean): string {
  const num = (n: number) => String(Math.round(n * 100) / 100);
  const line = (label: string, value: unknown) => (value === undefined || value === null || value === '' ? '' : `${label}: ${esc(value)}`);
  const address = [o.city, o.address].filter(Boolean).join(' - ');
  return [
    o.queued ? 'رقم الطلب: بانتظار نظام الطلبات' : line('رقم الطلب', o.orderNumber),
    line('تاريخ الطلب', orderTime(o.at)),
    ...(withCustomer
      ? [line('إسم العميل', o.name), line('رقم الهاتف', o.phone), line('عنوان العميل', address), line('ملاحظات', o.notes)]
      : [line('المدينة', o.city)]),
    line('إسم المنتج', o.product),
    line('إسم العرض', o.offer),
    o.total != null ? line('السعر', num(o.total)) : '',
    line('الكمية', o.quantity),
  ].filter(Boolean).join('\n');
}

/** Called once per order that reached (or is queued for) the OMS. Never throws into the order path. */
export function notifyOrder(ws: string, store: string, o: OrderNote) {
  try {
    const t = settingsOf(ws, store);
    if (!t?.enabled || !t.token_enc || !t.chat_id) return;
    run('INSERT INTO telegram_outbox(id,workspace_id,store_id,text,next_at,created_at) VALUES(?,?,?,?,?,?)', uid(), ws, storeOf(store), orderMessage(o, !!t.customer), Date.now(), Date.now());
    void drainTelegram(); // now, not at the next tick; the tick retries what fails
  } catch (e) { console.error('[telegram] could not queue', e instanceof Error ? e.message : e); }
}

/** A short note for the team (already HTML-escaped by the caller), through the same retrying outbox. */
export function notifyText(ws: string, store: string, text: string) {
  try {
    const t = settingsOf(ws, store);
    if (!t?.enabled || !t.token_enc || !t.chat_id) return;
    run('INSERT INTO telegram_outbox(id,workspace_id,store_id,text,next_at,created_at) VALUES(?,?,?,?,?,?)', uid(), ws, storeOf(store), text, Date.now(), Date.now());
    void drainTelegram();
  } catch (e) { console.error('[telegram] could not queue', e instanceof Error ? e.message : e); }
}

export async function send(t: Row, text: string) {
  const body: Record<string, unknown> = { chat_id: t.chat_id, text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (t.thread_id) body.message_thread_id = t.thread_id;
  return call(tokenOf(t), 'sendMessage', body);
}

let draining = false;
export async function drainTelegram(limit = 20): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    for (const m of all(`SELECT * FROM telegram_outbox WHERE status='pending' AND next_at<=? ORDER BY created_at LIMIT ?`, Date.now(), limit)) {
      const t = settingsOf(m.workspace_id, m.store_id);
      if (!t?.enabled || !t.token_enc) { run(`UPDATE telegram_outbox SET status='dropped' WHERE id=?`, m.id); continue; }
      let r: TgResult<unknown>;
      try { r = await send(t, m.text); } catch (e) { r = { ok: false, description: e instanceof Error ? e.message : 'network' }; }
      if (r.ok) { run(`UPDATE telegram_outbox SET status='sent', last_error=NULL WHERE id=?`, m.id); continue; }
      const attempts = m.attempts + 1;
      // A wrong token or a removed bot will not fix itself; a timeout or flood limit will.
      const final = !r.ok && (r.error_code === 401 || r.error_code === 403 || r.error_code === 400) ? true : attempts >= 8;
      run(`UPDATE telegram_outbox SET attempts=?, next_at=?, status=?, last_error=? WHERE id=?`, attempts, Date.now() + Math.min(3600_000, 30_000 * 2 ** attempts), final ? 'failed' : 'pending', why(r), m.id);
    }
    run(`DELETE FROM telegram_outbox WHERE status IN ('sent','dropped') AND created_at<?`, Date.now() - 7 * 864e5);
  } finally { draining = false; }
}

