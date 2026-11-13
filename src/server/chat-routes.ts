// The browser side of the confirmation chat. A session is reached only with the token handed to the
// browser that placed the order; changing an id or an order number in the page reaches nothing.
import { streamSSE } from 'hono/streaming';
import { rateLimit } from './db.ts';
import { clientIp, publicApp, sameOrigin } from './public.ts';
import { ChatBusy, ChatDuplicate, chatView, closeChat, ENDED, MAX_LEN, MAX_USER_MSGS, runTurn, sessionFor } from './chat.ts';

const CID = /^[A-Za-z0-9-]{8,64}$/;

publicApp.get('/lp-api/chat/:id', (c) => {
  if (!rateLimit(`chat_get:${clientIp(c)}`, 120, 60_000).ok) return c.json({ error: 'محاولات كثيرة جدًا' }, 429);
  const s = sessionFor(c.req.param('id'), c.req.header('x-chat-token'));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  c.header('Cache-Control', 'no-store');
  return c.json(chatView(s));
});

publicApp.post('/lp-api/chat/:id/messages', async (c) => {
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const rl = rateLimit(`chat_msg:${clientIp(c)}`, 60, 600_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return c.json({ error: `رسائل كتير ورا بعض، جرّب بعد ${rl.retryAfter} ثانية` }, 429); }
  const s = sessionFor(c.req.param('id'), c.req.header('x-chat-token'));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  if (ENDED.has(s.state)) return c.json({ error: s.state === 'EXPIRED' ? 'انتهت مدة هالمحادثة. فريقنا رح يتواصل معك لتأكيد الطلب.' : 'هالمحادثة انسكّرت.', state: s.state }, 410);
  if (s.user_msgs >= MAX_USER_MSGS) return c.json({ error: 'وصلنا لحد الرسائل بهالمحادثة. فريقنا رح يتواصل معك.' }, 429);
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

publicApp.post('/lp-api/chat/:id/close', (c) => {
  if (!sameOrigin(c)) return c.json({ error: 'طلب غير مسموح' }, 403);
  const s = sessionFor(c.req.param('id'), c.req.header('x-chat-token'));
  if (!s) return c.json({ error: 'المحادثة غير موجودة' }, 404);
  closeChat(s);
  return c.json({ ok: true });
});
