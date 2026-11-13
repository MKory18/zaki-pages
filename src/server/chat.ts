// The order-confirmation chat (سارة): one conversation per order, run by Claude with tools.
// The model never writes an order. Every decision goes through the OMS chat door
// (contracts/oms-lp.v1.md §8), and confirming is gated here in code, not only by the prompt.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { config } from './config.ts';
import { all, audit, get, run, uid, type Row } from './db.ts';
import { hmac, safeEqual, sha256 } from './secrets.ts';
import { oms, OmsRejected } from './oms.ts';
import { esc, notifyText } from './telegram.ts';
import { SYSTEM_PROMPT, TOOLS } from './chat-prompt.ts';
import { explicitCancel, explicitYes, mentionsAmount, said, splitQuick } from './chat-words.ts';
import type { ChatOrder } from '../shared/oms-types.ts';
import type { PageContent } from '../shared/sections.ts';

export type ChatState = 'INITIALIZING' | 'ACTIVE' | 'WAITING_FOR_CUSTOMER' | 'PROCESSING' | 'CONFIRMATION_PENDING' | 'CONFIRMED'
  | 'REJECTED' | 'CALLBACK_REQUESTED' | 'HUMAN_HANDOFF' | 'EXPIRED' | 'FAILED' | 'CLOSED';
/** No more messages once a conversation is in one of these. */
export const ENDED = new Set<string>(['EXPIRED', 'FAILED', 'CLOSED']);
/** States a turn may move through; the outcome states stay what they are while the customer keeps talking. */
const OPEN = new Set<string>(['ACTIVE', 'WAITING_FOR_CUSTOMER', 'PROCESSING', 'CONFIRMATION_PENDING']);

export const CHAT_TTL = 24 * 3600_000;
export const MAX_USER_MSGS = 40;
export const MAX_LEN = 1000;
const MAX_ROUNDS = 6;

export const WELCOME = 'أهلاً وسهلاً فيك ❤️ يعطيك العافية! أنا سارة من فريق خدمة العملاء. وصلني طلبك وحابة أتأكد معك من التفاصيل حتى نجهزه إلك بأسرع وقت. خلينا نراجع الطلب سوا؟';
export const WELCOME_QUICK = ['يلا نراجع الطلب', 'عندي سؤال عن المنتج', 'بدي أحكي مع موظف'];
const REFUSED = 'هالشي ما بقدر ساعدك فيه، بس فيني حوّلك لحدا من الفريق إذا بتحب.';
const SYSTEM_NOTE = '(رسالة من النظام)';

/** Bound to the session id with the server key: re-issued to the same browser on a repeated order press, never stored. */
export const chatToken = (id: string) => hmac(config.appKey, `chat:${id}`);

export function chatEnabled(content: PageContent | null | undefined): boolean {
  return !!config.anthropicKey && !!content?.sections.some((s) => s.type === 'form' && s.enabled && (s as { aiChat?: boolean }).aiChat);
}

// ── storage ──
function addMsg(sessionId: string, role: 'user' | 'assistant' | 'system', api: unknown, shown: string | null, quick: string[] = [], cid: string | null = null): number {
  return Number(run('INSERT INTO chat_messages(session_id,role,api,shown,quick,cid,at) VALUES(?,?,?,?,?,?,?)',
    sessionId, role, JSON.stringify(api), shown, quick.length ? JSON.stringify(quick) : null, cid, Date.now()).lastInsertRowid);
}
const setState = (id: string, state: ChatState, extra = '') => run(`UPDATE chat_sessions SET state=?, updated_at=?${extra} WHERE id=?`, state, Date.now(), id);
const saveOrder = (id: string, o: ChatOrder) => run('UPDATE chat_sessions SET order_json=?, updated_at=? WHERE id=?', JSON.stringify(o), Date.now(), id);
const addonOf = (s: Row): string => { try { return JSON.parse(get('SELECT receipt FROM orders WHERE id=?', s.order_id)?.receipt ?? '{}').addonToken ?? ''; } catch { return ''; } };

/** What the customer's own screen may show: their order, nothing about anyone else. */
export function publicOrder(o: ChatOrder) {
  return {
    orderNumber: o.orderNumber, confirmationStatus: o.confirmationStatus, currency: o.currency,
    items: o.items.map((i) => ({ name: i.name, offerName: i.offerName, quantity: i.quantity, freeQuantity: i.freeQuantity })),
    total: o.total, cod: o.cod, deliveryFee: o.deliveryFee, deliveryIncluded: o.deliveryIncluded, feeKnown: o.feeKnown, feeExact: o.feeExact,
    name: o.customer.name, city: o.customer.city, address: o.customer.address,
  };
}

/** Called right after the OMS created the order. Null means "no chat": the page then behaves exactly as before. */
export async function openChat(page: Row, orderIdem: string): Promise<{ id: string; token: string } | null> {
  const o = get(`SELECT * FROM orders WHERE idem=? AND status='sent'`, orderIdem);
  if (!o?.order_number) return null;
  const existing = get('SELECT id FROM chat_sessions WHERE order_number=?', o.order_number);
  if (existing) return { id: existing.id, token: chatToken(existing.id) };
  const addon = (() => { try { return JSON.parse(o.receipt).addonToken as string; } catch { return ''; } })();
  if (!addon) return null;
  let order: ChatOrder;
  try { order = await oms.chatOrder(o.order_number, addon, 4000); } catch { return null; }
  if (!['NEW', 'IN_PROGRESS'].includes(order.confirmationStatus)) return null;
  const id = uid(), now = Date.now();
  try {
    run(`INSERT INTO chat_sessions(id,workspace_id,page_id,order_id,order_number,state,order_json,created_at,updated_at,expires_at) VALUES(?,?,?,?,?,'INITIALIZING',?,?,?,?)`,
      id, page.workspace_id, page.id, o.id, o.order_number, JSON.stringify(order), now, now, now + CHAT_TTL);
  } catch {
    const again = get('SELECT id FROM chat_sessions WHERE order_number=?', o.order_number); // two presses at once
    return again ? { id: again.id, token: chatToken(again.id) } : null;
  }
  addMsg(id, 'user', `${SYSTEM_NOTE} الزبون أرسل الطلب رقم ${order.orderNumber} من صفحة «${page.name}» قبل لحظات، وانفتحت محادثة التأكيد تلقائيًا. انبعتت رسالة الترحيب.`, null);
  addMsg(id, 'assistant', [{ type: 'text', text: WELCOME }], WELCOME, WELCOME_QUICK);
  setState(id, 'ACTIVE');
  audit(page.workspace_id, 'سارة', 'chat.open', o.order_number);
  return { id, token: chatToken(id) };
}

/** The session behind an id and its token, or null. An old one turns EXPIRED here. */
export function sessionFor(id: string, token: string | undefined): Row | null {
  if (!/^[0-9a-f-]{36}$/.test(id) || !token) return null;
  const s = get('SELECT * FROM chat_sessions WHERE id=?', id);
  if (!s || !safeEqual(token, chatToken(id))) return null;
  if (!ENDED.has(s.state) && Date.now() > s.expires_at) { setState(s.id, 'EXPIRED'); s.state = 'EXPIRED'; }
  return s;
}

export function chatView(s: Row) {
  const msgs = all('SELECT role, shown, quick, at FROM chat_messages WHERE session_id=? AND shown IS NOT NULL ORDER BY id', s.id);
  const last = msgs.at(-1);
  return {
    state: s.state, expiresAt: s.expires_at, order: publicOrder(JSON.parse(s.order_json)),
    messages: msgs.map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.shown, at: m.at })),
    quick: last?.role === 'assistant' && !ENDED.has(s.state) && last.quick ? JSON.parse(last.quick) : [],
  };
}

export function closeChat(s: Row) {
  if (OPEN.has(s.state)) setState(s.id, 'CLOSED');
}

// ── one customer turn ──
export type Emit = (event: string, data: unknown) => void;
export class ChatBusy extends Error {}
export class ChatDuplicate extends Error {}

let client: Anthropic | null = null;
/** Swappable for tests. */
export function anthropic(): Anthropic {
  client ??= new Anthropic({ apiKey: config.anthropicKey, baseURL: config.anthropicBase, maxRetries: 2, timeout: 90_000 });
  return client;
}
export function resetAnthropic() { client = null; }

interface Ctx { s: Row; addon: string; userText: string; userMsgId: number; emit: Emit; close: boolean }

export async function runTurn(s: Row, text: string, cid: string, emit: Emit): Promise<void> {
  const now = Date.now();
  // One turn at a time per conversation; a stuck lock frees itself after two minutes.
  if (run('UPDATE chat_sessions SET busy_until=? WHERE id=? AND busy_until<?', now + 120_000, s.id, now).changes === 0) throw new ChatBusy();
  try {
    let userMsgId: number;
    try { userMsgId = addMsg(s.id, 'user', text, text, [], cid); } catch { throw new ChatDuplicate(); }
    run('UPDATE chat_sessions SET user_msgs=user_msgs+1, updated_at=? WHERE id=?', Date.now(), s.id);
    if (OPEN.has(s.state)) { setState(s.id, 'PROCESSING'); s.state = 'PROCESSING'; }
    const addon = addonOf(s);
    await noticeOutsideChange(s, addon, emit);
    const ctx: Ctx = { s, addon, userText: text, userMsgId, emit, close: false };
    await converse(ctx);
    if (ctx.close && OPEN.has(current(s.id).state)) setState(s.id, 'CLOSED');
  } finally {
    run(`UPDATE chat_sessions SET busy_until=0, state=CASE WHEN state IN ('PROCESSING','CONFIRMATION_PENDING') THEN 'WAITING_FOR_CUSTOMER' ELSE state END, updated_at=? WHERE id=?`, Date.now(), s.id);
    const after = current(s.id);
    emit('done', { state: after.state });
  }
}

const current = (id: string) => get('SELECT * FROM chat_sessions WHERE id=?', id)!;

/** The team may have confirmed or cancelled the order from the OMS while the customer was away. */
async function noticeOutsideChange(s: Row, addon: string, emit: Emit) {
  const before = JSON.parse(s.order_json) as ChatOrder;
  let order: ChatOrder;
  try { order = await oms.chatOrder(s.order_number, addon); } catch { return; }
  saveOrder(s.id, order);
  if (order.confirmationStatus === before.confirmationStatus) return;
  const mine = s.state === 'CONFIRMED' || s.state === 'REJECTED';
  if (!mine && order.confirmationStatus === 'CONFIRMED') setState(s.id, 'CONFIRMED');
  if (!mine && (order.confirmationStatus === 'CANCELLED' || order.confirmationStatus === 'REJECTED')) setState(s.id, 'REJECTED');
  addMsg(s.id, 'system', `حالة الطلب ${order.orderNumber} صارت ${order.confirmationStatus} من فريق الطلبات خارج هالمحادثة. احكي للزبون بلطف إذا بيلزم، وما تعيد تأكيد أو إلغاء.`, null);
  emit('order', publicOrder(order));
}

async function converse(ctx: Ctx) {
  let jsonRetries = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const messages = all('SELECT role, api FROM chat_messages WHERE session_id=? ORDER BY id', ctx.s.id)
      .map((r) => ({ role: r.role, content: JSON.parse(r.api) })) as Anthropic.Beta.BetaMessageParam[];
    const stream = anthropic().beta.messages.stream({
      model: config.anthropicModel,
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages,
      cache_control: { type: 'ephemeral' },
      output_config: { effort: config.anthropicEffort },
      ...(config.anthropicFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    });
    ctx.emit('start', {});
    stream.on('text', (d) => ctx.emit('delta', { t: d }));
    let msg: Anthropic.Beta.BetaMessage;
    try {
      msg = await stream.finalMessage();
      jsonRetries = 0;
    } catch (err) {
      // Only an unreadable tool input is retried here; the API's own errors go up.
      if (err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
      round--;
      continue;
    }
    if (msg.stop_reason === 'refusal') {
      addMsg(ctx.s.id, 'assistant', [{ type: 'text', text: REFUSED }], REFUSED, ['بدي أحكي مع موظف']);
      ctx.emit('bubble', { text: REFUSED, quick: ['بدي أحكي مع موظف'] });
      return;
    }
    // Kept as the model sent it (thinking included), minus the fallback markers. A tool call cut off by
    // any other stop is never run, and never kept: an unanswered call would break the next request.
    const content = msg.content.filter((b) => b.type !== 'fallback' && (msg.stop_reason === 'tool_use' || b.type !== 'tool_use'));
    const raw = content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    const { text, quick } = splitQuick(raw);
    addMsg(ctx.s.id, 'assistant', content, text || null, quick);
    if (text) ctx.emit('bubble', { text, quick });

    const uses = content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (!uses.length || msg.stop_reason !== 'tool_use') return;
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of uses) {
      ctx.emit('tool', { name: u.name });
      let r: ToolOut;
      try { r = await runTool(u.name, u.input, ctx); } catch (e) { r = { error: `tool failed: ${e instanceof Error ? e.message : 'unknown'}` }; }
      results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(r.error ? { error: r.error } : r.data), ...(r.error ? { is_error: true } : {}) });
    }
    addMsg(ctx.s.id, 'user', results, null);
  }
}

// ── tools ──
type ToolOut = { data?: unknown; error?: string };
const none = z.object({}).passthrough();
const SCHEMAS = {
  get_order_details: none,
  get_product_information: none,
  update_delivery_address: z.object({ city: z.string().trim().min(2).max(60), address: z.string().trim().min(5).max(200) }),
  update_order_quantity: z.object({ offer_id: z.string().min(1).max(64) }),
  calculate_order_total: z.object({ offer_id: z.string().max(64).optional(), city: z.string().max(60).optional() }),
  request_order_confirmation: z.object({ customer_words: z.string().trim().min(1).max(MAX_LEN) }),
  request_order_cancellation: z.object({ reason: z.string().trim().min(1).max(300), customer_words: z.string().trim().min(1).max(MAX_LEN) }),
  schedule_callback: z.object({ when: z.string().max(120).optional(), note: z.string().max(300).optional() }),
  transfer_to_human: z.object({ reason: z.string().trim().min(1).max(300) }),
  end_chat_session: none,
} as const;

function omsFail(e: unknown): ToolOut {
  if (e instanceof OmsRejected) return { error: `OMS refused (${e.status}): ${e.body.error}${e.body.fieldErrors ? ` ${JSON.stringify(e.body.fieldErrors)}` : ''}` };
  return { error: 'The order system is not reachable right now. Nothing was changed. Do not say it worked; offer to try again in a minute or to have the team call.' };
}

function changed(ctx: Ctx, order: ChatOrder) {
  saveOrder(ctx.s.id, order);
  // Everything said before this point is about the old order: the customer must hear the new one before confirming.
  run('UPDATE chat_sessions SET changed_msg=(SELECT COALESCE(MAX(id),0) FROM chat_messages WHERE session_id=?) WHERE id=?', ctx.s.id, ctx.s.id);
  ctx.emit('order', publicOrder(order));
}

const teamNote = (s: Row, line: string) => notifyText(s.workspace_id, `${line}\nرقم الطلب: ${esc(s.order_number)}`);

async function runTool(name: string, input: unknown, ctx: Ctx): Promise<ToolOut> {
  const schema = SCHEMAS[name as keyof typeof SCHEMAS];
  if (!schema) return { error: `unknown tool ${name}` };
  const p = schema.safeParse(input);
  if (!p.success) return { error: `invalid input: ${p.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` };
  const v = p.data as Record<string, string | undefined>;
  const { s, addon } = ctx;
  const order = (): ChatOrder => JSON.parse(current(s.id).order_json);
  const log = (action: string, detail?: unknown) => audit(s.workspace_id, 'سارة', action, s.order_number, detail);

  switch (name) {
    case 'get_order_details': {
      let o: ChatOrder;
      try { o = await oms.chatOrder(s.order_number, addon); } catch (e) { return omsFail(e); }
      saveOrder(s.id, o);
      run('UPDATE chat_sessions SET details_at=? WHERE id=?', Date.now(), s.id);
      const product = o.items[0] ? await oms.product(o.items[0].productId).catch(() => null) : null;
      const geo = product ? await oms.geo(product.country).catch(() => null) : null;
      return { data: { order: o, cities: geo?.regions.map((r) => r.name) ?? [] } };
    }
    case 'get_product_information': {
      const id = order().items[0]?.productId;
      const p = id ? await oms.product(id).catch(() => null) : null;
      if (!p) return { error: 'Product information is not available right now. Offer transfer_to_human for product questions.' };
      return { data: { name: p.name, description: p.description, store: p.storeName, currency: p.currency, offers: p.offers.map((o) => ({ id: o.id, name: o.name, quantity: o.quantity, freeQuantity: o.freeQuantity, price: o.price, deliveryIncluded: o.deliveryIncluded })) } };
    }
    case 'update_delivery_address': {
      try {
        const r = await oms.chatAction(s.order_number, 'address', { token: addon, city: v.city, address: v.address }, `chat-address:${s.id}:${ctx.userMsgId}:${sha256(`${v.city}|${v.address}`).slice(0, 16)}`);
        changed(ctx, r.order); log('chat.address', { city: v.city });
        return { data: { ok: true, order: r.order } };
      } catch (e) { return omsFail(e); }
    }
    case 'update_order_quantity': {
      try {
        const r = await oms.chatAction(s.order_number, 'offer', { token: addon, offerId: v.offer_id }, `chat-offer:${s.id}:${v.offer_id}:${ctx.userMsgId}`);
        changed(ctx, r.order); log('chat.offer', { offerId: v.offer_id });
        return { data: { ok: true, order: r.order } };
      } catch (e) { return omsFail(e); }
    }
    case 'calculate_order_total': {
      const o = order();
      const item = o.items[0];
      if (!item) return { error: 'The order has no line to price.' };
      try { return { data: await oms.quote({ productId: item.productId, offerId: v.offer_id || item.offerId, city: v.city || o.customer.city }) }; } catch (e) { return omsFail(e); }
    }
    case 'request_order_confirmation': {
      const now = current(s.id);
      if (now.state === 'CONFIRMED') return { data: { ok: true, already: true, order: order() } };
      if (!now.details_at) return { error: 'Not yet: call get_order_details and review the order with the customer first.' };
      // The customer must have read the amount they will pay, as it stands after the last change.
      const cod = (JSON.parse(now.order_json) as ChatOrder).cod;
      const spoke = all(`SELECT shown FROM chat_messages WHERE session_id=? AND role='assistant' AND shown IS NOT NULL AND id>? AND id<?`, s.id, now.changed_msg, ctx.userMsgId)
        .some((m) => mentionsAmount(m.shown, cod));
      if (!spoke) return { error: 'Not yet: the customer has not been told the current amount payable. Summarise the current order (items, amount payable on delivery, delivery fee, address) and ask for confirmation again.' };
      if (!said(ctx.userText, v.customer_words!) || !explicitYes(ctx.userText)) {
        log('chat.confirm_refused', { reason: 'not explicit' });
        return { error: 'Not confirmed: the customer\'s latest message is not a clear, unconditional yes to confirming. Ask them plainly whether to confirm the order.' };
      }
      setState(s.id, 'CONFIRMATION_PENDING'); ctx.emit('state', { state: 'CONFIRMATION_PENDING' });
      let r: { order: ChatOrder; already?: boolean };
      try { r = await oms.chatAction(s.order_number, 'confirm', { token: addon }, `chat-confirm:${s.id}`); } catch (e) { log('chat.confirm_failed'); return omsFail(e); }
      if (r.order?.confirmationStatus !== 'CONFIRMED') { log('chat.confirm_failed', { status: r.order?.confirmationStatus }); return { error: 'The order system did not confirm the order. Do not say it is confirmed; offer to have the team call.' }; }
      saveOrder(s.id, r.order);
      setState(s.id, 'CONFIRMED', `, outcome='confirmed', confirmed_at=${Date.now()}`);
      log('chat.confirmed', { already: !!r.already });
      if (!r.already) teamNote(s, '✅ زبون أكّد طلبه بمحادثة سارة');
      ctx.emit('confirmed', publicOrder(r.order));
      return { data: { ok: true, order: r.order } };
    }
    case 'request_order_cancellation': {
      if (!said(ctx.userText, v.customer_words!) || !explicitCancel(ctx.userText)) return { error: 'Not cancelled: the customer\'s latest message is not a clear wish to cancel. Ask them.' };
      try {
        const r = await oms.chatAction(s.order_number, 'cancel', { token: addon, reason: v.reason }, `chat-cancel:${s.id}`);
        saveOrder(s.id, r.order);
        setState(s.id, 'REJECTED', `, outcome='cancelled'`);
        log('chat.cancelled', { reason: v.reason });
        if (!r.already) teamNote(s, `❌ زبون ألغى طلبه بمحادثة سارة\nالسبب: ${esc(v.reason)}`);
        ctx.emit('order', publicOrder(r.order));
        return { data: { ok: true, order: r.order } };
      } catch (e) { return omsFail(e); }
    }
    case 'schedule_callback': {
      const note = [v.when && `الوقت المناسب: ${v.when}`, v.note].filter(Boolean).join(' — ') || 'الزبون طلب اتصال';
      try {
        await oms.chatAction(s.order_number, 'follow-up', { token: addon, kind: 'callback', note, ...(v.when ? { when: v.when } : {}) }, `chat-callback:${s.id}:${ctx.userMsgId}`);
        if (OPEN.has(current(s.id).state)) setState(s.id, 'CALLBACK_REQUESTED', `, outcome='callback'`);
        log('chat.callback', { when: v.when });
        teamNote(s, `📞 زبون طلب اتصال من محادثة سارة\n${esc(note)}`);
        return { data: { ok: true } };
      } catch (e) { return omsFail(e); }
    }
    case 'transfer_to_human': {
      try {
        await oms.chatAction(s.order_number, 'follow-up', { token: addon, kind: 'human', note: v.reason }, `chat-human:${s.id}:${ctx.userMsgId}`);
        if (OPEN.has(current(s.id).state)) setState(s.id, 'HUMAN_HANDOFF', `, outcome='human'`);
        log('chat.human', { reason: v.reason });
        teamNote(s, `🙋 زبون بدو موظف (محادثة سارة)\nالسبب: ${esc(v.reason)}`);
        return { data: { ok: true, note: 'A team member will contact the customer by phone soon.' } };
      } catch (e) { return omsFail(e); }
    }
    case 'end_chat_session':
      ctx.close = true;
      return { data: { ok: true } };
  }
  return { error: 'unhandled' };
}
