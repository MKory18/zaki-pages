// New orders to a Telegram group, into one topic if the group has topics.
// The bot token is stored encrypted and never leaves the server; messages wait in an outbox and are retried.
import { all, db, get, run, uid, type Row } from './db.ts';
import { config } from './config.ts';
import { decrypt } from './secrets.ts';

db.exec(`CREATE TABLE IF NOT EXISTS telegram (workspace_id TEXT PRIMARY KEY, token_enc TEXT, bot TEXT NOT NULL DEFAULT '', chat_id TEXT NOT NULL DEFAULT '', chat_title TEXT NOT NULL DEFAULT '', thread_id INTEGER, thread_name TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0, customer INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS telegram_outbox (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tg_due ON telegram_outbox(status, next_at);`);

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

export function settingsOf(ws: string): Row | undefined { return get('SELECT * FROM telegram WHERE workspace_id=?', ws); }
export function tokenOf(row: Row | undefined): string { try { return row?.token_enc ? decrypt(row.token_enc) : ''; } catch { return ''; } }

export interface OrderNote {
  orderNumber?: string; queued?: boolean; product: string; offer?: string; total?: number; currency?: string;
  name: string; phone: string; city: string; address?: string; notes?: string; page: string; source?: string; campaign?: string; country?: string; device?: string; app?: string;
}

export function orderMessage(o: OrderNote, withCustomer: boolean): string {
  const lines = [
    `🛒 <b>طلب جديد</b>${o.orderNumber ? ` <code>${esc(o.orderNumber)}</code>` : ''}${o.queued ? '\n⏳ <i>بانتظار نظام الطلبات، رح يوصل لحاله</i>' : ''}`,
    '',
    `📦 <b>${esc(o.product)}</b>${o.offer ? `\n🏷 ${esc(o.offer)}` : ''}`,
    o.total != null ? `💰 <b>${esc(o.total)} ${esc(o.currency ?? '')}</b>` : '',
  ];
  if (withCustomer) lines.push('', `👤 ${esc(o.name)}`, `📞 <code>${esc(o.phone)}</code>`, `📍 ${esc(o.city)}${o.address ? ` - ${esc(o.address)}` : ''}`, o.notes ? `📝 ${esc(o.notes)}` : '');
  else lines.push('', `📍 ${esc(o.city)}`);
  const from = [o.source && `المصدر: ${esc(o.source)}`, o.campaign && `الحملة: ${esc(o.campaign)}`, [o.country, o.device, o.app].filter(Boolean).map(esc).join(' · ')].filter(Boolean);
  lines.push('', `📄 ${esc(o.page)}`, ...from.map((x) => `<i>${x}</i>`));
  return lines.filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '')).join('\n').trim();
}

/** Called once per order that reached (or is queued for) the OMS. Never throws into the order path. */
export function notifyOrder(ws: string, o: OrderNote) {
  try {
    const t = settingsOf(ws);
    if (!t?.enabled || !t.token_enc || !t.chat_id) return;
    run('INSERT INTO telegram_outbox(id,workspace_id,text,next_at,created_at) VALUES(?,?,?,?,?)', uid(), ws, orderMessage(o, !!t.customer), Date.now(), Date.now());
    void drainTelegram(); // now, not at the next tick; the tick retries what fails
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
      const t = settingsOf(m.workspace_id);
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

