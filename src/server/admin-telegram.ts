// The Telegram card in settings: connect a bot, pick the group and topic, send a test.
import type { Context, Next } from 'hono';
import { adminApp, hereStore } from './admin.ts';
import { all, audit, get, run } from './db.ts';
import { storeById } from './stores.ts';
import { encrypt, secretHint } from './secrets.ts';
import { call, orderMessage, send, settingsOf, TOKEN, tokenOf, why, type TgResult } from './telegram.ts';

// ── settings screen ──
const need = async (c: Context<any>, next: Next) => (c.get('user').role === 'owner' ? next() : c.json({ error: 'ليس لديك صلاحية لهذا الإجراء' }, 403));

// Every route works on the store the person stands in (`hereStore`): each store has its own bot, group and topic.
function view(ws: string, sid: string) {
  const t = settingsOf(ws, sid);
  const failed = all(`SELECT last_error, created_at FROM telegram_outbox WHERE workspace_id=? AND store_id=? AND status='failed' ORDER BY created_at DESC LIMIT 1`, ws, sid)[0];
  const counts = get(`SELECT SUM(status='sent') sent, SUM(status='pending') pending, SUM(status='failed') failed FROM telegram_outbox WHERE workspace_id=? AND store_id=? AND created_at>?`, ws, sid, Date.now() - 7 * 864e5);
  return {
    store: sid, storeName: storeById(sid)?.name ?? '',
    connected: !!t?.token_enc, bot: t?.bot ?? '', tokenHint: t?.token_enc ? secretHint(tokenOf(t)) : '',
    chatId: t?.chat_id ?? '', chatTitle: t?.chat_title ?? '', threadId: t?.thread_id ?? null, threadName: t?.thread_name ?? '',
    enabled: !!t?.enabled, customer: t ? !!t.customer : true,
    week: { sent: Number(counts?.sent ?? 0), pending: Number(counts?.pending ?? 0), failed: Number(counts?.failed ?? 0) }, lastError: failed?.last_error ?? '',
  };
}

adminApp.get('/telegram', need, (c) => c.json(view(c.get('user').workspace_id, hereStore(c))));

/** Save the token (checked with Telegram first), the chat, the topic and the switches. */
adminApp.put('/telegram', need, async (c) => {
  const u = c.get('user'), ws = u.workspace_id, sid = hereStore(c);
  const b = await c.req.json().catch(() => ({})) as { token?: string; chatId?: string; chatTitle?: string; threadId?: number | string | null; threadName?: string; enabled?: boolean; customer?: boolean };
  const cur = settingsOf(ws, sid);
  let tokenEnc = cur?.token_enc ?? null, bot = cur?.bot ?? '';
  if (b.token !== undefined && b.token.trim()) {
    const token = b.token.trim();
    if (!TOKEN.test(token)) return c.json({ error: 'شكل التوكن غلط. انسخه كامل من BotFather' }, 400);
    let me: TgResult<{ username: string }>;
    try { me = await call(token, 'getMe'); } catch { return c.json({ error: 'ما قدرنا نوصل لتيليجرام، جرّب كمان شوي' }, 502); }
    if (!me.ok) return c.json({ error: `تيليجرام رفض التوكن: ${why(me)}` }, 400);
    tokenEnc = encrypt(token); bot = me.result.username;
  }
  const chatId = b.chatId !== undefined ? String(b.chatId).trim() : cur?.chat_id ?? '';
  if (chatId && !/^(-?\d{5,20}|@[\w]{4,40})$/.test(chatId)) return c.json({ error: 'رقم المجموعة غلط' }, 400);
  const threadRaw = b.threadId === undefined ? cur?.thread_id : b.threadId;
  const threadId = threadRaw === null || threadRaw === '' || threadRaw === undefined ? null : Math.round(Number(threadRaw));
  if (threadId !== null && !(threadId > 0)) return c.json({ error: 'رقم التوبك غلط' }, 400);
  const enabled = b.enabled !== undefined ? !!b.enabled : !!cur?.enabled;
  if (enabled && (!tokenEnc || !chatId)) return c.json({ error: 'اربط البوت واختار المجموعة قبل التشغيل' }, 400);
  run(`INSERT INTO telegram_store(workspace_id,store_id,token_enc,bot,chat_id,chat_title,thread_id,thread_name,enabled,customer,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id,store_id) DO UPDATE SET token_enc=excluded.token_enc, bot=excluded.bot, chat_id=excluded.chat_id, chat_title=excluded.chat_title, thread_id=excluded.thread_id, thread_name=excluded.thread_name, enabled=excluded.enabled, customer=excluded.customer, updated_at=excluded.updated_at`,
    ws, sid, tokenEnc, bot, chatId, String(b.chatTitle ?? cur?.chat_title ?? '').slice(0, 120), threadId, String(b.threadName ?? (threadId === cur?.thread_id ? cur?.thread_name : '') ?? '').slice(0, 120),
    enabled ? 1 : 0, b.customer !== undefined ? (b.customer ? 1 : 0) : cur ? cur.customer : 1, Date.now());
  audit(ws, u.email, 'telegram.update', sid, { chatId, threadId, enabled, tokenChanged: !!b.token });
  return c.json(view(ws, sid));
});

adminApp.delete('/telegram', need, (c) => {
  const u = c.get('user'), sid = hereStore(c);
  run('DELETE FROM telegram_store WHERE workspace_id=? AND store_id=?', u.workspace_id, sid);
  run(`UPDATE telegram_outbox SET status='dropped' WHERE workspace_id=? AND store_id=? AND status='pending'`, u.workspace_id, sid);
  audit(u.workspace_id, u.email, 'telegram.disconnect', sid);
  return c.json(view(u.workspace_id, sid));
});

/**
 * The groups and topics the bot has seen lately: add the bot to the group, write any message in the topic, then ask.
 * Saves the user from digging for chat ids.
 */
adminApp.post('/telegram/discover', need, async (c) => {
  const token = tokenOf(settingsOf(c.get('user').workspace_id, hereStore(c)));
  if (!token) return c.json({ error: 'احفظ توكن البوت أول' }, 400);
  let r: TgResult<any[]>;
  try { r = await call(token, 'getUpdates', { limit: 100, allowed_updates: ['message', 'my_chat_member', 'channel_post'] }); } catch { return c.json({ error: 'ما قدرنا نوصل لتيليجرام' }, 502); }
  if (!r.ok) return c.json({ error: `تيليجرام: ${why(r)}` }, 400);
  const chats = new Map<string, { chatId: string; title: string; type: string; forum: boolean; threads: Map<number, string> }>();
  for (const up of r.result) {
    const msg = up.message ?? up.channel_post ?? up.my_chat_member;
    const chat = msg?.chat;
    if (!chat || chat.type === 'private') continue;
    const k = String(chat.id);
    const entry = chats.get(k) ?? { chatId: k, title: chat.title ?? k, type: chat.type, forum: !!chat.is_forum, threads: new Map() };
    const th = up.message?.message_thread_id;
    if (th && up.message?.is_topic_message) {
      const name = up.message.forum_topic_created?.name ?? up.message.reply_to_message?.forum_topic_created?.name ?? entry.threads.get(th) ?? `توبك ${th}`;
      entry.threads.set(th, name);
    }
    chats.set(k, entry);
  }
  // What the bot did see, so an empty list can say why.
  const privateOnly = r.result.length > 0 && chats.size === 0;
  return c.json({ chats: [...chats.values()].map((x) => ({ ...x, threads: [...x.threads].map(([id, name]) => ({ id, name })) })), seen: r.result.length, privateOnly });
});

/**
 * The sure way: a link to any message in the topic ("Copy message link" in Telegram).
 * t.me/c/<id>/<topic>/<message> in a private group, t.me/<name>/<topic>/<message> in a public one; without the topic part, the whole group.
 */
export function parseMessageLink(raw: string): { chatId: string; threadId: number | null } | null {
  const m = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:(c)\/(\d{5,20})|([A-Za-z]\w{3,40}))\/(\d+)(?:\/(\d+))?\/?(?:\?.*)?$/.exec(raw.trim());
  if (!m) return null;
  const chatId = m[1] ? `-100${m[2]}` : `@${m[3]}`;
  // Two numbers: topic then message. One number: only the message, in the group's general chat.
  const threadId = m[5] ? Number(m[4]) : null;
  return { chatId, threadId };
}

adminApp.post('/telegram/link', need, async (c) => {
  const u = c.get('user'), ws = u.workspace_id, sid = hereStore(c);
  const t = settingsOf(ws, sid), token = tokenOf(t);
  if (!token) return c.json({ error: 'احفظ توكن البوت أول' }, 400);
  const b = await c.req.json().catch(() => ({})) as { link?: string };
  const parsed = parseMessageLink(String(b.link ?? ''));
  if (!parsed) return c.json({ error: 'هاد مش رابط رسالة. بتيليجرام اكبس على رسالة بالتوبك واختار «نسخ رابط الرسالة»' }, 400);
  let chat: TgResult<{ id: number; title?: string; is_forum?: boolean; type: string }>;
  try { chat = await call(token, 'getChat', { chat_id: parsed.chatId }); } catch { return c.json({ error: 'ما قدرنا نوصل لتيليجرام' }, 502); }
  if (!chat.ok) return c.json({ error: 'البوت مش شايف هالمجموعة. ضيفه للمجموعة أول (ويفضّل مشرف)، وبعدين جرّب مرة تانية' }, 400);
  const botId = token.split(':')[0];
  const member = await call<{ status: string }>(token, 'getChatMember', { chat_id: chat.result.id, user_id: Number(botId) }).catch(() => null);
  if (member?.ok && ['left', 'kicked'].includes(member.result.status)) return c.json({ error: 'البوت مش عضو بالمجموعة. ضيفه وجرّب مرة تانية' }, 400);
  if (member?.ok && member.result.status === 'restricted') return c.json({ error: 'البوت ممنوع يكتب بالمجموعة. فك عنه القيود أو خلّيه مشرف' }, 400);
  const threadId = chat.result.is_forum ? parsed.threadId : null;
  run(`INSERT INTO telegram_store(workspace_id,store_id,token_enc,bot,chat_id,chat_title,thread_id,thread_name,enabled,customer,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id,store_id) DO UPDATE SET chat_id=excluded.chat_id, chat_title=excluded.chat_title, thread_id=excluded.thread_id, thread_name=excluded.thread_name, updated_at=excluded.updated_at`,
    ws, sid, t!.token_enc, t!.bot, String(chat.result.id), String(chat.result.title ?? '').slice(0, 120), threadId, threadId ? `توبك ${threadId}` : '', t!.enabled, t!.customer, Date.now());
  audit(ws, u.email, 'telegram.update', sid, { chatId: String(chat.result.id), threadId, via: 'link' });
  return c.json(view(ws, sid));
});

adminApp.post('/telegram/test', need, async (c) => {
  const ws = c.get('user').workspace_id;
  const t = settingsOf(ws, hereStore(c));
  if (!t?.token_enc || !t.chat_id) return c.json({ error: 'اربط البوت واختار المجموعة أول' }, 400);
  const sample = orderMessage({ orderNumber: 'TEST-0001', product: 'منتج تجريبي', offer: 'قطعتين: 25 + توصيل مجاني', total: 25, currency: 'JOD', quantity: 2, name: 'زبون تجريبي', phone: '0790000000', city: 'عمّان', address: 'الشارع الرئيسي', page: 'صفحة تجريبية' }, !!t.customer);
  let r: TgResult<unknown>;
  try { r = await send(t, `🧪 رسالة تجربة من Zaki pages\n\n${sample}`); } catch { return c.json({ error: 'ما قدرنا نوصل لتيليجرام' }, 502); }
  if (!r.ok) return c.json({ error: `تيليجرام رفض الرسالة: ${why(r)}` }, 400);
  return c.json({ ok: true });
});
