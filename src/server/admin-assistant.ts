// The assistant screen: its profile and personality, a connection check, a test chat on a practice
// order, and the log of real conversations with customers.
import type { Context, Next } from 'hono';
import { streamSSE } from 'hono/streaming';
import { adminApp, hereStore } from './admin.ts';
import { all, audit, get, rateLimit, type Row } from './db.ts';
import { config } from './config.ts';
import { dropOwnProfile, ownProfile, profileOf, profileSchema, saveProfile, SandboxRefused } from './assistant.ts';
import { allStores, storeById } from './stores.ts';
import { ChatBusy, chatView, ENDED, MAX_LEN, openSandbox, runTurn, shownState, unblockChat } from './chat.ts';
import { LlmError, pingModel } from './chat-llm.ts';
import { OmsDown, OmsRejected } from './oms.ts';
import { aiKey, hasAiKey } from './ai-key.ts';
import { parseImages, publicImages } from '../shared/chat-images.ts';

const NO_KEY = 'ما في مفتاح للموديل: حطّه من «الإعدادات» ← «مفتاح الذكاء الاصطناعي»، أو ضيف AI_API_KEY بإعدادات التطبيق بـ Coolify';

const RANK: Record<string, number> = { viewer: 0, editor: 1, publisher: 2, owner: 3 };
const atLeast = (role: string) => async (c: Context<any>, next: Next) => (RANK[c.get('user').role] >= RANK[role] ? next() : c.json({ error: 'ليس لديك صلاحية لهذا الإجراء' }, 403));
const ws = (c: Context<any>): string => c.get('user').workspace_id;

adminApp.get('/assistant', (c) => {
  const { key, source } = aiKey();
  // Where the key comes from, never the key: «الإعدادات» (saved, encrypted) or the app's environment (Coolify).
  // The assistant of the store the owner works in (the workspace's, until that store has its own).
  const sid = hereStore(c), several = allStores().length > 1;
  return c.json({ profile: profileOf(ws(c), sid), store: several ? { name: storeById(sid)?.name ?? '', own: ownProfile(ws(c), sid) } : null, status: { configured: !!key, keySource: key ? source : null, base: config.aiBase, model: config.aiModel || null } });
});

adminApp.put('/assistant', atLeast('publisher'), async (c) => {
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const parsed = profileSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.issues[0].message }, 400);
  // The general assistant (every store without one of its own, and the only one of a one-store install), unless the
  // store the owner works in has its own — or is being given one now (`own: true`, «مساعد خاص لهالمتجر»).
  const sid = hereStore(c), own = body.own === true || ownProfile(ws(c), sid);
  saveProfile(ws(c), parsed.data, own ? sid : null);
  audit(ws(c), c.get('user').email, 'assistant.profile', own ? sid : undefined, { name: parsed.data.name, allPages: parsed.data.allPages });
  return c.json({ profile: parsed.data, store: allStores().length > 1 ? { name: storeById(sid)?.name ?? '', own } : null });
});
/** «مساعد خاص لهالمتجر» off: the store speaks with the general assistant again (its own is forgotten). */
adminApp.delete('/assistant/own', atLeast('publisher'), (c) => {
  const sid = hereStore(c);
  dropOwnProfile(ws(c), sid);
  audit(ws(c), c.get('user').email, 'assistant.profile', sid, { own: false });
  return c.json({ profile: profileOf(ws(c), sid), store: allStores().length > 1 ? { name: storeById(sid)?.name ?? '', own: false } : null });
});

/** One tiny request, to see the key, the address and the model answer. */
adminApp.post('/assistant/ping', atLeast('editor'), async (c) => {
  const { key } = aiKey();
  if (!key) return c.json({ ok: false, error: NO_KEY });
  return c.json(await pingModel(key));
});

// ── test chat ──
const sandboxOf = (c: Context<any>): Row | undefined => get('SELECT * FROM chat_sessions WHERE id=? AND workspace_id=? AND sandbox=1', c.req.param('id'), ws(c));

adminApp.post('/assistant/test', atLeast('editor'), async (c) => {
  if (!hasAiKey()) return c.json({ error: NO_KEY }, 409);
  const b = await c.req.json().catch(() => ({})) as { productId?: unknown; pageId?: unknown };
  const pageId = typeof b.pageId === 'string' ? b.pageId : '';
  if (!pageId && (typeof b.productId !== 'string' || !b.productId)) return c.json({ error: 'اختار منتج أو صفحة' }, 400);
  try { return c.json(await openSandbox(ws(c), String(b.productId ?? ''), pageId, hereStore(c))); } catch (e) {
    if (e instanceof SandboxRefused || e instanceof OmsRejected) return c.json({ error: e instanceof SandboxRefused ? e.body.error : e.body.error }, e.status as 400);
    if (e instanceof OmsDown) return c.json({ error: 'تعذر الوصول إلى نظام الطلبات الآن' }, 503);
    throw e;
  }
});

adminApp.get('/assistant/test/:id', (c) => {
  const s = sandboxOf(c);
  return s ? c.json({ ...chatView(s), blocked: !!s.blocked_at, sandboxOrder: JSON.parse(s.order_json) }) : c.json({ error: 'المحادثة غير موجودة' }, 404);
});

adminApp.post('/assistant/test/:id/messages', atLeast('editor'), async (c) => {
  if (!rateLimit(`assistant_test:${ws(c)}`, 120, 600_000).ok) return c.json({ error: 'رسائل كتير ورا بعض، استنى شوي' }, 429);
  const s = sandboxOf(c);
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  if (ENDED.has(shownState(s))) return c.json({ error: s.blocked_at ? 'المحادثة محظورة: فكّ الحظر أو ابدأ وحدة جديدة' : 'هالمحادثة انتهت، ابدأ وحدة جديدة', state: shownState(s) }, 410);
  const b = await c.req.json().catch(() => null) as { text?: unknown } | null;
  const text = typeof b?.text === 'string' ? b.text.trim() : '';
  if (!text || text.length > MAX_LEN) return c.json({ error: 'اكتب رسالة' }, 400);
  c.header('Cache-Control', 'no-store');
  return streamSSE(c, async (st) => {
    let q: Promise<unknown> = Promise.resolve();
    const emit = (event: string, data: unknown) => { q = q.then(() => st.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {}); };
    try { await runTurn(s, text, crypto.randomUUID(), emit); } catch (e) {
      emit('error', { message: e instanceof ChatBusy ? 'لسا عم يرد على الرسالة اللي قبل' : e instanceof LlmError ? `الموديل ما ردّ: ${e.message}` : 'صار خطأ بالرد' });
    }
    await q;
  });
});

// ── real conversations ──
const STATES = ['ACTIVE', 'WAITING_FOR_CUSTOMER', 'CONFIRMED', 'REJECTED', 'CALLBACK_REQUESTED', 'HUMAN_HANDOFF', 'EXPIRED', 'CLOSED', 'FAILED'];
adminApp.get('/chats', (c) => {
  const state = c.req.query('state');
  // BLOCKED is not a state: the conversation keeps its own, and the flag says the assistant stopped.
  const where = state === 'BLOCKED' ? 'AND s.blocked_at>0' : state && STATES.includes(state) ? 'AND s.state=?' : '';
  const rows = all(`SELECT s.id, s.order_number, s.state, s.outcome, s.details, s.user_msgs, s.created_at, s.updated_at, s.order_json, s.blocked_at, p.name page_name, p.slug
    FROM chat_sessions s LEFT JOIN pages p ON p.id=s.page_id WHERE s.workspace_id=? AND s.store_id=? AND s.sandbox=0 ${where}
    ORDER BY s.created_at DESC LIMIT 200`, ...[ws(c), hereStore(c), ...(where.includes('?') ? [state!] : [])]);
  const counts = Object.fromEntries(all(`SELECT state, COUNT(*) n FROM chat_sessions WHERE workspace_id=? AND store_id=? AND sandbox=0 AND created_at>? GROUP BY state`, ws(c), hereStore(c), Date.now() - 30 * 864e5).map((r) => [r.state, r.n]));
  const blocked = get(`SELECT COUNT(*) n FROM chat_sessions WHERE workspace_id=? AND store_id=? AND sandbox=0 AND blocked_at>0`, ws(c), hereStore(c))!.n;
  return c.json({
    counts, blocked: Number(blocked),
    chats: rows.map((r) => {
      const o = JSON.parse(r.order_json);
      return { id: r.id, orderNumber: r.order_number, state: r.state, outcome: r.outcome, details: r.details ?? '', blocked: !!r.blocked_at, messages: r.user_msgs, createdAt: r.created_at, updatedAt: r.updated_at, page: r.page_name ?? '', slug: r.slug ?? '', customer: o.customer?.name ?? '', cod: o.cod, currency: o.currency };
    }),
  });
});

/** The whole conversation as it happened, the tools the assistant used included. */
adminApp.get('/chats/:id', (c) => {
  const s = get('SELECT * FROM chat_sessions WHERE id=? AND workspace_id=?', c.req.param('id'), ws(c));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  const msgs = all('SELECT role, api, shown, at, author, images FROM chat_messages WHERE session_id=? ORDER BY id', s.id).flatMap((m) => {
    const api = JSON.parse(m.api);
    const out: { kind: string; text: string; at: number; images?: ReturnType<typeof publicImages> }[] = [];
    // Pictures the assistant sent from «مكتبة الصور», as the customer saw them.
    if (m.images) return [{ kind: 'images', text: m.shown ?? '', at: m.at, images: publicImages(parseImages(m.images)) }];
    // A line from the team in the OMS inbox «رسائل اللاندينج» (§11), or the conversation handed back to the assistant.
    if (m.author === 'staff') return [{ kind: 'note', text: m.shown ? `فريق الدعم (من نظام الطلبات): ${m.shown}` : 'رجعت المحادثة للمساعدة من نظام الطلبات', at: m.at }];
    if (m.shown) out.push({ kind: m.role === 'user' ? 'user' : 'assistant', text: m.shown, at: m.at });
    for (const t of api.tool_calls ?? []) out.push({ kind: 'tool', text: `${t.function.name}(${t.function.arguments})`, at: m.at });
    if (m.role === 'tool') out.push({ kind: 'result', text: String(api.content).slice(0, 600), at: m.at });
    if (m.role === 'system') out.push({ kind: 'note', text: api.content, at: m.at });
    return out;
  });
  return c.json({ id: s.id, orderNumber: s.order_number, state: s.state, outcome: s.outcome, details: s.details ?? '', sandbox: !!s.sandbox, blocked: !!s.blocked_at, staff: !!s.staff_paused, offtopic: Number(s.offtopic ?? 0), order: JSON.parse(s.order_json), messages: msgs });
});

/** A blocked conversation goes on: the off-topic count starts from zero. The order was never touched. Test chats too. */
adminApp.post('/chats/:id/unblock', atLeast('publisher'), (c) => {
  const s = get('SELECT * FROM chat_sessions WHERE id=? AND workspace_id=?', c.req.param('id'), ws(c));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  if (!s.blocked_at) return c.json({ ok: true, already: true });
  unblockChat(s, c.get('user').email);
  return c.json({ ok: true });
});
