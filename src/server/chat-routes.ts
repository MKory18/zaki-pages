// The browser side of the confirmation chat. A session is reached only with the token handed to the
// browser that placed the order; changing an id or an order number in the page reaches nothing.
import { streamSSE } from 'hono/streaming';
import { get, rateLimit } from './db.ts';
import { hasAiKey } from './ai-key.ts';
import { omsFor, showsHidden } from './oms.ts';
import { storeOfPage } from './stores.ts';
import { config } from './config.ts';
import { omsAttribution } from '../shared/attribution.ts';
import { clientIp, publicApp, sameOrigin, servedContent } from './public.ts';
import { callNowEnabled, ChatBusy, ChatDuplicate, chatView, closeChat, ENDED, MAX_LEN, MAX_USER_MSGS, openIntake, preChatEnabled, runTurn, sessionFor, shownState, staffSince } from './chat.ts';

const CID = /^[A-Za-z0-9-]{8,64}$/;
/** Messages a customer may send while a person from the team holds the conversation (no model is asked meanwhile). */
const STAFF_MAX_USER_MSGS = 200;

publicApp.get('/lp-api/chat/:id', (c) => {
  if (!rateLimit(`chat_get:${clientIp(c)}`, 120, 60_000).ok) return c.json({ error: 'محاولات كثيرة جدًا' }, 429);
  const s = sessionFor(c.req.param('id'), c.req.header('x-chat-token'));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  c.header('Cache-Control', 'no-store');
  return c.json(chatView(s));
});

// The open chat window asks every few seconds whether the team wrote (§11). Read from this server's own store only:
// the OMS is asked once for every conversation by the server, never once per window.
publicApp.get('/lp-api/chat/:id/staff', (c) => {
  if (!rateLimit(`chat_poll:${clientIp(c)}`, 120, 60_000).ok) return c.json({ error: 'محاولات كثيرة جدًا' }, 429);
  const s = sessionFor(c.req.param('id'), c.req.header('x-chat-token'));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  const after = Number(c.req.query('after') ?? 0);
  c.header('Cache-Control', 'no-store');
  return c.json(staffSince(s, Number.isSafeInteger(after) && after > 0 ? after : 0));
});

publicApp.post('/lp-api/chat/:id/messages', async (c) => {
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const rl = rateLimit(`chat_msg:${clientIp(c)}`, 60, 600_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return c.json({ error: `رسائل كتير ورا بعض، جرّب بعد ${rl.retryAfter} ثانية` }, 429); }
  const s = sessionFor(c.req.param('id'), c.req.header('x-chat-token'));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  const shown = shownState(s);
  if (ENDED.has(shown)) return c.json({ error: shown === 'EXPIRED' ? 'انتهت مدة هالمحادثة. فريقنا رح يتواصل معك لتأكيد الطلب.' : 'هالمحادثة انسكّرت.', state: shown }, 410);
  // The limit guards the model's cost; while a person from the team holds the conversation it is theirs, up to a wider bound.
  if (s.user_msgs >= (s.staff_paused ? STAFF_MAX_USER_MSGS : MAX_USER_MSGS)) return c.json({ error: 'وصلنا لحد الرسائل بهالمحادثة. فريقنا رح يتواصل معك.' }, 429);
  const b = await c.req.json().catch(() => null) as { text?: unknown; cid?: unknown } | null;
  const text = typeof b?.text === 'string' ? b.text.trim() : '';
  if (!text || text.length > MAX_LEN || typeof b?.cid !== 'string' || !CID.test(b.cid)) return c.json({ error: `الرسالة لازم تكون بين حرف و${MAX_LEN} حرف` }, 400);
  const cid = b.cid;
  c.header('Cache-Control', 'no-store');
  c.header('X-Accel-Buffering', 'no');
  return streamSSE(c, async (st) => {
    // Events go out in order even though the turn fires them without waiting.
    let q: Promise<unknown> = Promise.resolve();
    const emit = (event: string, data: unknown) => { q = q.then(() => st.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {}); };
    try {
      await runTurn(s, text, cid, emit);
    } catch (e) {
      if (e instanceof ChatBusy) emit('error', { message: 'سارة عم ترد على رسالتك السابقة، لحظة.' });
      else if (e instanceof ChatDuplicate) emit('error', { message: 'هالرسالة وصلت من قبل.', duplicate: true });
      else { console.error('[chat]', e instanceof Error ? e.message : e); emit('error', { message: 'صار في مشكلة بالرد، جرّب كمان مرة أو اطلب موظف.' }); }
    }
    await q;
  });
});

// A store product page: «اطلب الآن» starts a chat that takes the order. A landing page whose form leaves
// «محادثة سارة قبل الطلب» on: «عندك سؤال؟» starts the same chat before any order (same limits, same inbox).
publicApp.post('/lp-api/store-chat/:slug', async (c) => {
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const ip = clientIp(c);
  if (!rateLimit(`store_chat:${ip}`, 20, 600_000).ok) return c.json({ error: 'محاولات كثيرة جدًا، جرّب بعد شوي' }, 429);
  if (!hasAiKey()) return c.json({ error: 'المحادثة مش متاحة هلأ' }, 503);
  const slug = c.req.param('slug');
  const page = /^[a-z0-9-]{2,60}$/.test(slug) ? get(`SELECT * FROM pages WHERE slug=? AND status='published'`, slug) : undefined;
  if (!page?.product_id) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  const b = await c.req.json().catch(() => ({})) as { offerId?: unknown; attr?: unknown; variant?: unknown; call?: unknown };
  // A landing page opens it only where the served version of its form leaves it on — or for «📞 اتصل الآن» where
  // Sarah's call is on for the page.
  if (page.kind !== 'store') {
    let on = false;
    try { const served = servedContent(page, b.variant); on = preChatEnabled(served, page) || (b.call === true && callNowEnabled(served, page)); } catch { /* an unreadable page: off */ }
    if (!on) return c.json({ error: 'الصفحة غير موجودة' }, 404);
  }
  const product = await omsFor(storeOfPage(page)).product(page.product_id, showsHidden(page)).catch(() => null);
  if (!product || product.status !== 'ACTIVE' || !product.storeActive) return c.json({ error: 'هذا المنتج غير متاح للطلب حاليًا' }, 409);
  // The ad this visit came from, shaped for the OMS; kept with the session for the order, never shown to the model.
  const attribution = omsAttribution(b.attr, `${config.publicBase}/lp/${page.slug}`) as Record<string, string>;
  const chat = await openIntake(page, product, typeof b.offerId === 'string' ? b.offerId.slice(0, 64) : '', { ip, ua: (c.req.header('user-agent') ?? '').slice(0, 300), attribution });
  c.header('Cache-Control', 'no-store');
  return c.json(chat);
});

publicApp.post('/lp-api/chat/:id/close', (c) => {
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const s = sessionFor(c.req.param('id'), c.req.header('x-chat-token'));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  closeChat(s);
  return c.json({ ok: true });
});
