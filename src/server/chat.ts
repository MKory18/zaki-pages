// The order-confirmation chat (سارة): one conversation per order, run by a model on an OpenAI-compatible
// endpoint with tools. The model never writes an order. Every decision goes through the OMS chat door
// (contracts/oms-lp.v1.md §8), and confirming is gated here in code, not only by the prompt.
import { z } from 'zod';
import { complete, type LlmMessage } from './chat-llm.ts';
import { config } from './config.ts';
import { hasAiKey } from './ai-key.ts';
import { all, audit, get, run, uid, type Row } from './db.ts';
import { hmac, safeEqual, sha256 } from './secrets.ts';
import { omsFor, OmsRejected, pageShowsHidden, showsHidden } from './oms.ts';
import { rowStore, storeCountry, storeOfPage, storeOrDefault } from './stores.ts';
import { rowCountry } from './countries.ts';
import { esc, notifyText } from './telegram.ts';
import { CALL_NOTE, INTAKE_PROMPT, INTAKE_TOOLS, LANDING_INTAKE_NOTE, TOOLS, TOPIC_PROMPT, VOICE_INTAKE_PROMPT, VOICE_PROMPT } from './chat-prompt.ts';
import { raddOn } from './radd-settings.ts';
import { CALL_LABEL, CALL_MARK, CALL_MAX_SECONDS } from '../shared/call.ts';
import { draftOrder, placeChatOrder, type Visit } from './store.ts';
import type { OmsProduct, OmsVariants } from '../shared/oms-types.ts';
import { comboById, piecesOf, variantsOf } from '../shared/variants.ts';
import { doorFor, pageInfoOf, pageNotesOf, productInfoOf, profileFor, profileOf, SandboxRefused, sandboxOrder, systemPromptFor, welcomeOf } from './assistant.ts';
import { explicitCancel, explicitYes, mentionsAmount, said, splitQuick } from './chat-words.ts';
import type { ChatOrder } from '../shared/oms-types.ts';
import type { PageContent } from '../shared/sections.ts';
import { relaySoon } from './chat-inbox.ts';
import { photoCounts, pickImages } from './chat-images.ts';
import { IMAGES_PER_SEND, KIND_AR, imagesPlaceholder, parseImages, publicImages, type ChatImage, type MediaKind } from '../shared/chat-images.ts';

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

const BLANK = 'عذرًا، ما وصلني الرد منيح. فيك تعيد رسالتك؟ وإذا بتحب بحوّلك لحدا من الفريق.';
const SYSTEM_NOTE = '(رسالة من النظام)';

/**
 * This many off-topic customer messages in a row close the conversation; one on-topic message starts the count again.
 * A customer who is fooling around or abusive (TROLL) closes it at once (the owner, 30/11: «لازم تسوي كتم للعميل اذا طلع برا
 * الموضوع او لاحظت انو ممكن يكون يتهبل»).
 */
export const OFFTOPIC_LIMIT = 3;
/** The last thing a blocked conversation says, once. Neutral: the order stays exactly as it was. */
export const BLOCKED_LINE = 'شكرًا إلك 🙏 هالمحادثة انسكّرت هون، وفريقنا بيتواصل معك إذا في شي بخصوص طلبك.';
/** What the customer's screen is told: a blocked conversation is simply closed. */
export const shownState = (s: Row): string => (s.blocked_at ? 'CLOSED' : s.state);

/** Bound to the session id with the server key: re-issued to the same browser on a repeated order press, never stored. */
export const chatToken = (id: string) => hmac(config.appKey, `chat:${id}`);

/** On where the page's form asks for it, or everywhere once the owner puts the assistant in charge of all pages. */
export function chatEnabled(content: PageContent | null | undefined, workspaceId: string, store?: string | null): boolean {
  if (!hasAiKey()) return false;
  return profileOf(workspaceId, store).allPages || !!content?.sections.some((s) => s.type === 'form' && s.enabled && (s as { aiChat?: boolean }).aiChat);
}

/** «عندك سؤال؟» before the order: a landing page (not a store page) with a product, whose form leaves it on (the default). */
export function preChatEnabled(content: PageContent | null | undefined, page: { kind?: string | null; product_id?: string | null }): boolean {
  if (!hasAiKey() || page.kind === 'store' || !page.product_id) return false;
  return !!content?.sections.some((s) => s.type === 'form' && s.enabled && (s as { preChat?: boolean }).preChat !== false);
}

/** «📞 اتصل الآن» on a landing page: Sarah's voice call is on and the page has Sarah — with or without «عندك سؤال؟». */
export function callNowEnabled(content: PageContent | null | undefined, page: Row): boolean {
  if (!raddOn() || page.kind === 'store' || !page.product_id) return false;
  return chatEnabled(content, String(page.workspace_id), storeOfPage(page)) || preChatEnabled(content, page);
}

// ── storage: every row is one message exactly as the model saw it ──
function addMsg(sessionId: string, api: LlmMessage, shown: string | null, quick: string[] = [], cid: string | null = null, images: ChatImage[] | null = null): number {
  const id = Number(run('INSERT INTO chat_messages(session_id,role,api,shown,quick,cid,at,images) VALUES(?,?,?,?,?,?,?,?)',
    sessionId, api.role, JSON.stringify(api), shown, quick.length ? JSON.stringify(quick) : null, cid, Date.now(), images?.length ? JSON.stringify(images) : null).lastInsertRowid);
  // Every line the customer sees goes to the OMS inbox «رسائل اللاندينج» (§11), in the background; a test chat nowhere.
  if (shown !== null && (api.role === 'user' || api.role === 'assistant')) relaySoon(sessionId);
  return id;
}
/** The conversation for the model. Notes from the system go in as marked user text: not every server takes a late system message. */
function history(s: Row): LlmMessage[] {
  const base = systemPromptFor(profileFor(s.workspace_id, s.page_id, !!s.sandbox), pageNotesOf(s.page_id, !!s.sandbox), rowCountry(s));
  const intake = current(s.id).mode === 'intake';
  // Opened with «عندك سؤال؟» on a landing page, not with «اطلب الآن» on a store page.
  const landing = intake && get('SELECT kind FROM pages WHERE id=?', s.page_id)?.kind !== 'store';
  // «مكالمة سارة» on: she may offer the call button (after the rules, which stay the cached prefix).
  const calls = (!intake || landing) && !s.sandbox && raddOn() ? `\n\n${CALL_NOTE}` : '';
  const out: LlmMessage[] = [{ role: 'system', content: intake ? `${base}\n\n${INTAKE_PROMPT}${landing ? `\n\n${LANDING_INTAKE_NOTE}` : ''}${calls}` : `${base}${calls}` }];
  for (const r of all('SELECT api, images FROM chat_messages WHERE session_id=? ORDER BY id', s.id)) {
    // A line of pictures sits between a tool call and its result; the result already tells the model what was sent.
    if (r.images) continue;
    let m = JSON.parse(r.api) as LlmMessage;
    if (m.role === 'system') m = { role: 'user', content: `${SYSTEM_NOTE} ${m.content}` };
    const prev = out.at(-1)!;
    if (m.role === 'user' && prev.role === 'user') { prev.content = `${prev.content}\n\n${m.content}`; continue; }
    out.push(m);
  }
  return out;
}
const setState = (id: string, state: ChatState, extra = '') => run(`UPDATE chat_sessions SET state=?, updated_at=?${extra} WHERE id=?`, state, Date.now(), id);
const saveOrder = (id: string, o: ChatOrder) => run('UPDATE chat_sessions SET order_json=?, updated_at=? WHERE id=?', JSON.stringify(o), Date.now(), id);
const addonOf = (s: Row): string => { try { return JSON.parse(get('SELECT receipt FROM orders WHERE id=?', s.order_id)?.receipt ?? '{}').addonToken ?? ''; } catch { return ''; } };

/** What the customer's own screen may show: their order, nothing about anyone else. */
export function publicOrder(o: ChatOrder) {
  return {
    orderNumber: o.orderNumber, confirmationStatus: o.confirmationStatus, currency: o.currency,
    items: o.items.map((i) => ({ name: i.name, offerName: i.offerName, quantity: piecesOf(i) })),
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
  try { order = await omsFor(storeOfPage(page)).chatOrder(o.order_number, addon, 4000); } catch { return null; }
  if (!['NEW', 'IN_PROGRESS'].includes(order.confirmationStatus)) return null;
  const id = uid(), now = Date.now();
  try {
    run(`INSERT INTO chat_sessions(id,workspace_id,page_id,order_id,order_number,state,order_json,created_at,updated_at,expires_at,country,store_id) VALUES(?,?,?,?,?,'INITIALIZING',?,?,?,?,?,?)`,
      id, page.workspace_id, page.id, o.id, o.order_number, JSON.stringify(order), now, now, now + CHAT_TTL, storeCountry(storeOfPage(page)), storeOfPage(page));
  } catch {
    const again = get('SELECT id FROM chat_sessions WHERE order_number=?', o.order_number); // two presses at once
    return again ? { id: again.id, token: chatToken(again.id) } : null;
  }
  greet(id, page.workspace_id, page.id, false, order.orderNumber, page.name);
  audit(page.workspace_id, 'المساعد الذكي', 'chat.open', o.order_number);
  return { id, token: chatToken(id) };
}

function greet(id: string, workspaceId: string, pageId: string, draft: boolean, orderNumber: string, pageName: string) {
  const p = profileFor(workspaceId, pageId, draft), welcome = welcomeOf(p);
  addMsg(id, { role: 'user', content: `${SYSTEM_NOTE} الزبون أرسل الطلب رقم ${orderNumber} من صفحة «${pageName}» قبل لحظات، وانفتحت محادثة التأكيد تلقائيًا. انبعتت رسالة الترحيب.` }, null);
  addMsg(id, { role: 'assistant', content: welcome }, welcome, p.quick);
  setState(id, 'ACTIVE');
}

/** A visitor pressed «اطلب الآن» on a store product page, or «عندك سؤال؟» on a landing page before ordering:
 *  a conversation that answers questions and can take the order itself. */
export async function openIntake(page: Row, product: OmsProduct, offerId: string, visit: Visit, sandbox = false): Promise<{ id: string; token: string }> {
  const id = uid(), now = Date.now();
  const draft = draftOrder(product, offerId);
  run(`INSERT INTO chat_sessions(id,workspace_id,page_id,order_id,order_number,state,order_json,created_at,updated_at,expires_at,mode,attr,sandbox,country,store_id) VALUES(?,?,?,'',?,'INITIALIZING',?,?,?,?,'intake',?,?,?,?)`,
    id, page.workspace_id, page.id, `draft-${id}`, JSON.stringify(draft), now, now, now + CHAT_TTL, JSON.stringify(visit), sandbox ? 1 : 0, storeCountry(storeOfPage(page)), storeOfPage(page));
  const p = profileFor(page.workspace_id, page.id, sandbox);
  if (page.kind !== 'store') {
    // A landing page: the visitor came to ask, and the page's form stays the main way to order.
    const hello = `أهلاً وسهلاً فيك ❤️ أنا ${p.name}. إذا عندك أي سؤال عن «${product.name}» أو العروض أو التوصيل، اسألني هون. وإذا حابب، بقدر سجّلك الطلب من هون كمان.`;
    addMsg(id, { role: 'user', content: `${SYSTEM_NOTE} زائر فتح المحادثة من صفحة الهبوط «${page.name}» بزر «عندك سؤال؟» قبل ما يطلب. لسا ما في طلب: جاوب أسئلته، وإذا بده يطلب فيك تاخد الطلب هون، أو بيقدر يعبّي استمارة الصفحة.` }, null);
    addMsg(id, { role: 'assistant', content: hello }, hello, ['شو العروض؟', 'كيف التوصيل؟', 'بدي أطلب']);
    setState(id, 'ACTIVE');
    return { id, token: chatToken(id) };
  }
  const chose = offerId && draft.items[0].offerId === offerId ? ` اخترت «${draft.items[0].offerName}»، اختيار موفّق 👌` : '';
  const welcome = `أهلاً وسهلاً فيك ❤️ أنا ${p.name}، رح ساعدك تطلب «${product.name}» بدقيقة وحدة.${chose} شو حابب نعمل؟`;
  addMsg(id, { role: 'user', content: `${SYSTEM_NOTE} زائر جاي من إعلان فتح المحادثة من صفحة المنتج «${page.name}» وضغط «اطلب الآن». لسا ما في طلب: ساعده يطلب.${chose ? ` اختار العرض ${draft.items[0].offerName} (${draft.items[0].offerId}).` : ''}` }, null);
  addMsg(id, { role: 'assistant', content: welcome }, welcome, chose ? ['يلا نكمل الطلب', 'شو باقي العروض؟', 'عندي سؤال'] : ['بدي أطلب', 'شو العروض؟', 'عندي سؤال']);
  setState(id, 'ACTIVE');
  return { id, token: chatToken(id) };
}

/** The visitor talked with the assistant before ordering, then ordered through the page's form: the same conversation
 *  goes on, now about that order, so the OMS inbox shows one thread with the order number. Null when it cannot
 *  (the caller then opens a separate confirmation chat, as before). `review`: the page has the confirmation chat on. */
export async function continueChat(s: Row, page: Row, orderIdem: string, review: boolean): Promise<{ id: string; token: string; open: boolean } | null> {
  const o = get(`SELECT * FROM orders WHERE idem=? AND status='sent'`, orderIdem);
  if (!o?.order_number || s.sandbox || s.mode !== 'intake' || s.page_id !== page.id || s.blocked_at || ENDED.has(s.state)) return null;
  if (get('SELECT 1 x FROM chat_sessions WHERE order_number=?', o.order_number)) return null;
  const addon = (() => { try { return JSON.parse(o.receipt).addonToken as string; } catch { return ''; } })();
  let order: ChatOrder | null = null;
  if (addon) { try { order = await omsFor(storeOfPage(page)).chatOrder(o.order_number, addon, 4000); } catch { /* its details follow on the next turn */ } }
  const held: ChatOrder = order ?? { ...(JSON.parse(s.order_json) as ChatOrder), orderNumber: o.order_number, confirmationStatus: 'NEW' };
  const live = ['NEW', 'IN_PROGRESS'].includes(held.confirmationStatus);
  const now = Date.now();
  try {
    const moved = run(`UPDATE chat_sessions SET mode='confirm', order_id=?, order_number=?, order_json=?, quote=NULL, state='ACTIVE', expires_at=?, updated_at=?,
        changed_msg=(SELECT COALESCE(MAX(id),0) FROM chat_messages WHERE session_id=?) WHERE id=? AND mode='intake'`,
      o.id, o.order_number, JSON.stringify(held), now + CHAT_TTL, now, s.id, s.id).changes;
    if (!moved) return null;
  } catch { return null; } // the order already has a conversation (two presses at once)
  const open = review && live;
  addMsg(s.id, { role: 'user', content: `${SYSTEM_NOTE} الزبون أرسل الطلب رقم ${o.order_number} من استمارة صفحة «${page.name}» قبل لحظات، بعد ما حكى معك هون. صار في طلب: من هلأ هالمحادثة عن هالطلب.` }, null);
  const line = open
    ? `تمام، وصلني طلبك رقم ${o.order_number} ✅ خلينا نراجع التفاصيل سوا حتى نجهزه إلك بأسرع وقت؟`
    : `تمام، وصلني طلبك رقم ${o.order_number} ✅ فريقنا رح يتواصل معك لتأكيده، وإذا عندك أي سؤال أنا هون.`;
  addMsg(s.id, { role: 'assistant', content: line }, line, open ? ['يلا نراجع الطلب', 'بدي أحكي مع موظف'] : []);
  audit(page.workspace_id, 'المساعد الذكي', 'chat.open', o.order_number);
  return { id: s.id, token: chatToken(s.id), open };
}

/** A practice conversation for the owner: a real product and real prices, and no order anywhere.
 *  Given a landing page, it runs as that page: its product, and its own assistant from the draft being edited. */
export async function openSandbox(workspaceId: string, productId: string, pageId = '', store = ''): Promise<{ id: string }> {
  const page = pageId ? get('SELECT id, name, product_id, kind, workspace_id, country, store_id, show_hidden_offers FROM pages WHERE id=? AND workspace_id=?', pageId, workspaceId) : undefined;
  if (pageId && !page) throw new SandboxRefused(404, 'الصفحة غير موجودة');
  if (page && !page.product_id) throw new SandboxRefused(409, 'هالصفحة مش مربوطة بمنتج');
  // A page's test chat is that page's store; a product's, the store the owner is working in.
  const sid = page ? storeOfPage(page) : storeOrDefault(store), oms = omsFor(sid);
  // The page's own offers: its hidden ones only where its «إظهار العرض المخفي» is on.
  const p = await oms.product(page?.product_id ?? productId, showsHidden(page));
  // A store page's test chat takes a practice order, as a visitor from an ad would.
  if (page?.kind === 'store' && p) return { id: (await openIntake(page, p, '', { ip: 'local', ua: '', attribution: {} }, true)).id };
  if (!p) throw new SandboxRefused(404, 'المنتج غير موجود بنظام الطلبات');
  const regions = (await oms.geo(p.country))?.regions ?? [];
  if (!regions.length) throw new SandboxRefused(409, 'ما في مناطق لبلد هالمنتج بنظام الطلبات');
  const order = await sandboxOrder(sid, p.id, '', regions[0].name, 'عنوان تجريبي، شارع رئيسي 1', undefined, [], showsHidden(page));
  const id = uid(), now = Date.now();
  run(`DELETE FROM chat_sessions WHERE sandbox=1 AND created_at<?`, now - CHAT_TTL);
  run(`INSERT INTO chat_sessions(id,workspace_id,page_id,order_id,order_number,state,order_json,created_at,updated_at,expires_at,sandbox,country,store_id) VALUES(?,?,?,'',?,'INITIALIZING',?,?,?,?,1,?,?)`,
    id, workspaceId, page?.id ?? '', `${order.orderNumber}-${id.slice(0, 8)}`, JSON.stringify(order), now, now, now + CHAT_TTL, storeCountry(sid), sid);
  greet(id, workspaceId, page?.id ?? '', true, order.orderNumber, page?.name ?? 'صفحة تجريبية');
  return { id };
}

/** The session behind an id and its token, or null. An old one turns EXPIRED here. */
export function sessionFor(id: string, token: string | undefined): Row | null {
  if (!/^[0-9a-f-]{36}$/.test(id) || !token) return null;
  const s = get('SELECT * FROM chat_sessions WHERE id=?', id);
  if (!s || s.sandbox || !safeEqual(token, chatToken(id))) return null;
  if (!ENDED.has(s.state) && Date.now() > s.expires_at) { setState(s.id, 'EXPIRED'); s.state = 'EXPIRED'; }
  return s;
}

/** A line a person from the team wrote in the OMS inbox (§11): the customer sees it under «فريق الدعم». */
const staffLine = (m: Row) => ({ id: Number(m.id), role: 'assistant' as const, by: 'staff' as const, text: m.shown as string, at: m.at as number });

export function chatView(s: Row) {
  const msgs = all('SELECT id, role, shown, quick, at, author, images FROM chat_messages WHERE session_id=? AND shown IS NOT NULL ORDER BY id', s.id);
  // Buttons belong to the last words the assistant wrote: a line of pictures after them keeps them.
  const last = msgs.findLast((m) => !m.images);
  const p = profileFor(s.workspace_id, s.page_id, !!s.sandbox);
  const call = callRefusal(s) === '';
  const quick: string[] = last?.role === 'assistant' && !s.staff_paused && !ENDED.has(shownState(s)) && last.quick ? JSON.parse(last.quick) : [];
  // Right after the order, before the customer wrote anything: the call is one of the first choices (the owner, 31/12).
  // Second, after the first choice, so a phone's row of buttons shows it without scrolling.
  if (call && !s.user_msgs && !quick.includes(CALL_LABEL)) { quick.splice(1, 0, CALL_LABEL); quick.splice(4); }
  return {
    agent: { name: p.name, subtitle: p.subtitle, avatar: p.avatar, avatarY: p.avatarY },
    call,
    state: shownState(s), expiresAt: s.expires_at, order: publicOrder(JSON.parse(s.order_json)),
    // The team holds this conversation: the assistant stays silent until they give it back.
    staff: !!s.staff_paused,
    messages: msgs.map((m) => (m.author === 'staff' ? staffLine(m)
      : m.images ? { id: Number(m.id), role: 'assistant' as const, text: '', at: m.at, images: publicImages(parseImages(m.images)) }
      : { id: Number(m.id), role: m.role === 'user' ? 'user' : 'assistant', text: m.shown, at: m.at })),
    quick,
  };
}

/** What the team wrote since `after` (a line id), and whether they still hold the conversation: the open window's poll. */
export function staffSince(s: Row, after: number) {
  const rows = all(`SELECT id, shown, at FROM chat_messages WHERE session_id=? AND author='staff' AND shown IS NOT NULL AND id>? ORDER BY id LIMIT 50`, s.id, after);
  return { staff: !!s.staff_paused, state: shownState(s), messages: rows.map(staffLine) };
}

export function closeChat(s: Row) {
  if (OPEN.has(s.state)) setState(s.id, 'CLOSED');
}

// ── one customer turn ──
export type Emit = (event: string, data: unknown) => void;
export class ChatBusy extends Error {}
export class ChatDuplicate extends Error {}

/** `fromCall`: the turn right after a voice call, whose customer words are what the transcription heard. */
interface Ctx { s: Row; addon: string; userText: string; userMsgId: number; emit: Emit; close: boolean; fromCall?: boolean }

export async function runTurn(s: Row, text: string, cid: string, emit: Emit): Promise<void> {
  const now = Date.now();
  // One turn at a time per conversation; a stuck lock frees itself after two minutes.
  if (run('UPDATE chat_sessions SET busy_until=? WHERE id=? AND busy_until<?', now + 120_000, s.id, now).changes === 0) throw new ChatBusy();
  try {
    if (current(s.id).blocked_at) return; // blocked while this message waited
    // What the assistant said last, read before this message lands: it is what a short reply answers.
    const lastSaid = get(`SELECT shown FROM chat_messages WHERE session_id=? AND role='assistant' AND shown IS NOT NULL AND images IS NULL ORDER BY id DESC LIMIT 1`, s.id)?.shown ?? '';
    let userMsgId: number;
    try { userMsgId = addMsg(s.id, { role: 'user', content: text }, text, [], cid); } catch { throw new ChatDuplicate(); }
    run('UPDATE chat_sessions SET user_msgs=user_msgs+1, updated_at=? WHERE id=?', Date.now(), s.id);
    // A person from the team holds this conversation (§11): the message went to them, and the assistant says nothing.
    if (current(s.id).staff_paused) { emit('staff', {}); return; }
    if (OPEN.has(s.state)) { setState(s.id, 'PROCESSING'); s.state = 'PROCESSING'; }
    const addon = addonOf(s);
    const [topic] = await Promise.all([topicOf(s, lastSaid, text), current(s.id).mode !== 'intake' ? noticeOutsideChange(s, addon, emit) : null]);
    const ctx: Ctx = { s, addon, userText: text, userMsgId, emit, close: false };
    if (topic === 'troll') { block(ctx, 'troll'); return; }
    if (countTopic(s.id, topic) >= OFFTOPIC_LIMIT) { block(ctx, 'off'); return; }
    await converse(ctx);
    if (ctx.close && OPEN.has(current(s.id).state)) setState(s.id, 'CLOSED');
  } finally {
    run(`UPDATE chat_sessions SET busy_until=0, state=CASE WHEN state IN ('PROCESSING','CONFIRMATION_PENDING') THEN 'WAITING_FOR_CUSTOMER' ELSE state END, updated_at=? WHERE id=?`, Date.now(), s.id);
    const after = current(s.id);
    emit('done', { state: shownState(after) });
  }
}

// ── «مكالمة سارة»: a voice call with the same assistant, from inside this chat (RADD carries the voice) ──
/** Calls one conversation may hold: each is a few minutes of a paid voice model. */
export const MAX_CALLS = 3;
/** Why this conversation cannot start a call now, in the customer's words; empty when it can. */
export function callRefusal(s: Row): string {
  // Before the order («عندك سؤال؟» / «اتصل الآن» on a landing page) or about it; never on a store page's order-taking chat.
  const before = s.mode === 'intake' && get('SELECT kind FROM pages WHERE id=?', s.page_id)?.kind !== 'store';
  if (!raddOn() || s.sandbox || (s.mode !== 'confirm' && !before)) return 'المكالمة مش متاحة هون.';
  if (s.blocked_at || ENDED.has(shownState(s))) return 'هالمحادثة انسكّرت.';
  if (s.staff_paused) return 'فريق الدعم معك هلق بالمحادثة.';
  if (!OPEN.has(s.state)) return 'طلبك صار عند الفريق، ما في داعي لمكالمة هلق.';
  if (!before) {
    let status = '';
    try { status = (JSON.parse(s.order_json) as ChatOrder).confirmationStatus; } catch { /* unreadable: no call */ }
    if (!['NEW', 'IN_PROGRESS'].includes(status)) return 'طلبك صار عند الفريق، ما في داعي لمكالمة هلق.';
  }
  if (Number(s.calls ?? 0) >= MAX_CALLS) return 'وصلنا لحد المكالمات بهالمحادثة، كمّل معنا كتابة.';
  return '';
}

/** Takes the conversation for the length of a call (no written turn meanwhile) and counts it. False when it is busy. */
export function beginCall(id: string): boolean {
  const now = Date.now();
  return run('UPDATE chat_sessions SET busy_until=?, calls=calls+1, updated_at=? WHERE id=? AND busy_until<? AND calls<?',
    now + (CALL_MAX_SECONDS + 150) * 1000, now, id, now, MAX_CALLS).changes === 1;
}
/** A call that never reached the voice service: it does not count, and the chat is free again. */
export function cancelCall(id: string) {
  run('UPDATE chat_sessions SET busy_until=0, calls=MAX(calls-1,0), updated_at=? WHERE id=?', Date.now(), id);
}

const LEVANTINE_VOICE = 'Speak natural Syrian Levantine Arabic (شامي), like a friendly shop assistant on the phone: «أهلين فيك»، «تمام، ولا يهمك»، «خليني أتأكد معك». No Modern Standard Arabic, no Gulf or Egyptian words.';
const EGYPTIAN_VOICE = 'Speak natural Egyptian Arabic (مصري), like a friendly shop assistant on the phone: «أهلاً بيك»، «تمام، ولا يهمك»، «خليني أتأكد معاك». No Modern Standard Arabic, no Syrian or Gulf words.';
const clip = (v: unknown, n: number) => { const t = typeof v === 'string' ? v : JSON.stringify(v ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };

/**
 * What the voice model is told: the same assistant (name, the page's country Arabic, the owner's and the page's notes),
 * the order as it stands now and the offers this page sells. Customer data goes to the voice model by the owner's choice
 * (31/12: «متل سارة»), and nowhere else.
 */
export async function callPlan(s: Row): Promise<{ instructions: string; dialect: string; lang: string }> {
  // Before the order (a landing page's «اتصل الآن»): the product and its offers only, nothing about anyone.
  const intake = s.mode === 'intake';
  let o = JSON.parse(s.order_json) as ChatOrder;
  if (!intake) { try { o = await doorFor(s, addonOf(s)).order(); saveOrder(s.id, o); } catch { /* the order as last read */ } }
  const p = profileFor(s.workspace_id, s.page_id, false), eg = rowCountry(s) === 'EG';
  const hidden = pageShowsHidden(s.page_id), productId = o.items[0]?.productId ?? '';
  const product = productId ? await omsFor(rowStore(s)).product(productId, hidden).catch(() => null) : null;
  const offers = (product?.offers ?? o.offers).map((x) => ({ name: x.name, pieces: piecesOf(x), price: x.price, ...('deliveryIncluded' in x && x.deliveryIncluded ? { deliveryIncluded: true } : {}) }));
  const order = {
    ...publicOrder(o),
    pieces: o.items.flatMap((i) => i.units?.map((u) => u.label) ?? []),
    money: 'cod is what the customer pays on delivery. If feeKnown is false the delivery fee is added when the team confirms (never call it free); if feeExact is false the fee is a maximum.',
  };
  const owner = (productId ? productInfoOf(s.workspace_id, productId) : null) ?? pageInfoOf(s.page_id, false);
  const notes = [p.persona.trim() && `The store owner on your personality and the store (the rules above win):\n${clip(p.persona.trim(), 2000)}`, pageNotesOf(s.page_id, false).trim() && `This page's own notes for its product (the rules above win):\n${clip(pageNotesOf(s.page_id, false).trim(), 2000)}`].filter(Boolean).join('\n\n');
  const facts = owner || intake ? { name: product?.name ?? o.items[0]?.name, ...(intake && product?.description ? { description: product.description } : {}), ...(owner ?? {}) } : null;
  const instructions = (intake ? VOICE_INTAKE_PROMPT : VOICE_PROMPT)
    .replace('{name}', p.name).replace('{dialect}', eg ? EGYPTIAN_VOICE : LEVANTINE_VOICE).replace('{orderNumber}', o.orderNumber)
    .replace('{order}', clip(order, 2500)).replace('{offers}', clip(offers, 1500))
    .replace('{product}', facts ? `\n\n<product>\n${clip(facts, 4000)}\n</product>` : '')
    .replace('{notes}', notes ? `\n\n<owner_notes>\n${notes}\n</owner_notes>` : '');
  return { instructions, dialect: eg ? 'المصرية' : 'الشامية', lang: eg ? 'ar-EG' : 'ar-Levantine' };
}

export interface CallLine { role: 'user' | 'assistant'; text: string }
/** The most lines of one call kept in the chat (a long call keeps its end, where the decision is). */
const CALL_MAX_LINES = 80;
const CALL_START_NOTE = (secs: number) => `صار في مكالمة صوتية بينك وبين الزبون من هالمحادثة (${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} دقيقة). هي سطورها كما انكتبت آليًا من الصوت، وممكن يكون فيها أخطاء تفريغ:`;
const CALL_END_NOTE = 'خلصت المكالمة، والزبون رجع عالمحادثة المكتوبة. نفّذ هلق بأدواتك اللي اتفقتوا عليه بالمكالمة: تعديل العنوان أو العرض أو المقاسات بعد ما الزبون قال «إي» عليه. إذا وافق الزبون بالمكالمة بوضوح على تأكيد الطلب بعد ما سمع المبلغ، استدعِ request_order_confirmation بكلماته من المكالمة؛ وإذا رفض النظام، اكتب ملخص الطلب مع المبلغ واطلب منه يأكد بكبسة. إذا ما اتفقتوا على شي، لخّص بسطر وين وصلتوا واسأله شو بيحب. رسالة وحدة قصيرة، بلا ما تعيد كل المكالمة.';

const CALL_END_INTAKE_NOTE = 'خلصت المكالمة (قبل أي طلب)، والزائر رجع عالمحادثة المكتوبة. لخّص بسطر وين وصلتوا. إذا بده يطلب، اطلب منه يكتب هون اسمه ورقمه ومدينته وعنوانه (أو يعبّي استمارة الصفحة)، وما تسجّل طلب من كلام المكالمة لحاله. رسالة وحدة قصيرة.';

/**
 * The call ended: its lines join the chat (shown with «📞»), then the assistant takes one written turn on them under the
 * same gates as any other — the amount must have been said, the customer's words a clear yes — so nothing changes the
 * order that a written chat could not have changed. Runs while the call still holds the conversation; frees it after.
 */
export async function endCall(id: string, lines: CallLine[], secs: number, emit: Emit): Promise<void> {
  try {
    const s = current(id);
    const clean = lines.map((l) => ({ role: l.role, text: l.text.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN) })).filter((l) => l.text).slice(-CALL_MAX_LINES);
    if (!clean.some((l) => l.role === 'user')) return; // the customer said nothing: nothing to keep, nothing to act on
    if (s.blocked_at || ENDED.has(shownState(s))) return;
    addMsg(id, { role: 'system', content: CALL_START_NOTE(Math.max(0, Math.round(secs))) }, null);
    const ids: { role: string; text: string; id: number }[] = [];
    for (const l of clean) {
      const shown = `${CALL_MARK} ${l.text}`;
      ids.push({ ...l, id: addMsg(id, { role: l.role, content: shown }, shown) });
      emit('line', { role: l.role, text: shown });
    }
    run('UPDATE chat_sessions SET user_msgs=user_msgs+1, updated_at=? WHERE id=?', Date.now(), id);
    if (!s.sandbox) audit(s.workspace_id, 'المساعد الذكي', 'chat.call', s.order_number, { secs: Math.round(secs), lines: clean.length });
    addMsg(id, { role: 'system', content: s.mode === 'intake' ? CALL_END_INTAKE_NOTE : CALL_END_NOTE }, null);
    if (current(id).staff_paused) { emit('staff', {}); return; }
    // What the customer answered: their words after the assistant last said the amount (else their last few lines).
    const lastUser = ids.findLast((l) => l.role === 'user')!;
    const cod = (JSON.parse(current(id).order_json) as ChatOrder).cod;
    const spokeAt = ids.findLastIndex((l) => l.role === 'assistant' && l.id < lastUser.id && mentionsAmount(l.text, cod));
    const answer = (spokeAt >= 0 ? ids.slice(spokeAt + 1) : ids).filter((l) => l.role === 'user').slice(spokeAt >= 0 ? -6 : -3);
    const userText = answer.map((l) => l.text).join('\n').slice(0, MAX_LEN);
    if (OPEN.has(s.state)) setState(id, 'PROCESSING');
    const addon = addonOf(s);
    if (s.mode !== 'intake') await noticeOutsideChange(current(id), addon, emit);
    const ctx: Ctx = { s: current(id), addon, userText, userMsgId: lastUser.id, emit, close: false, fromCall: true };
    await converse(ctx);
    if (ctx.close && OPEN.has(current(id).state)) setState(id, 'CLOSED');
  } finally {
    run(`UPDATE chat_sessions SET busy_until=0, state=CASE WHEN state IN ('PROCESSING','CONFIRMATION_PENDING') THEN 'WAITING_FOR_CUSTOMER' ELSE state END, updated_at=? WHERE id=?`, Date.now(), id);
    emit('done', { state: shownState(current(id)) });
  }
}

// ── staying on topic: the model labels each customer message in its own small request ──
/** 'on', 'off', 'troll', or null when the model could not tell (then the count stays where it is). */
async function topicOf(s: Row, lastSaid: string, text: string): Promise<'on' | 'off' | 'troll' | null> {
  let product = '';
  try { product = (JSON.parse(s.order_json) as ChatOrder).items[0]?.name ?? ''; } catch { /* no product name */ }
  try {
    const r = await complete([
      { role: 'system', content: TOPIC_PROMPT },
      { role: 'user', content: `Product: ${product}\nThe assistant's last message: «${lastSaid.slice(0, 500)}»\nThe customer's message: «${text}»` },
    ], [], () => {}, { maxTokens: 400, temperature: 0, timeoutMs: 20_000 });
    const m = /\b(ON|OFF|TROLL)\b/i.exec(r.content);
    return m ? (m[1].toLowerCase() as 'on' | 'off' | 'troll') : null;
  } catch { return null; }
}

/** Off-topic adds one; on-topic starts again from zero. Returns the run of off-topic messages so far. */
function countTopic(id: string, topic: 'on' | 'off' | 'troll' | null): number {
  if (topic === 'off') run('UPDATE chat_sessions SET offtopic=offtopic+1 WHERE id=?', id);
  else if (topic === 'on') run('UPDATE chat_sessions SET offtopic=0 WHERE id=?', id);
  return Number(current(id).offtopic);
}

/** The assistant stops: one neutral line, the chat closes, the team hears it. The order is not touched. */
function block(ctx: Ctx, why: 'off' | 'troll') {
  const { s } = ctx, now = Date.now();
  run('UPDATE chat_sessions SET blocked_at=?, updated_at=? WHERE id=?', now, now, s.id);
  addMsg(s.id, { role: 'assistant', content: BLOCKED_LINE }, BLOCKED_LINE);
  ctx.emit('bubble', { text: BLOCKED_LINE, quick: [] });
  if (!s.sandbox) audit(s.workspace_id, 'المساعد الذكي', 'chat.blocked', s.order_number);
  const reason = why === 'troll' ? 'الزبون عم يتهبّل أو يغلط' : `${OFFTOPIC_LIMIT} رسائل ورا بعض خارج الموضوع`;
  teamNote(s, `🚫 محادثة سارة انسكّرت لحالها: ${reason}.\nالطلب ما تغيّر. فيكن تفكّوا الحظر من «المساعد الذكي» ← «المحادثات».`);
}

/** An admin lets the conversation go on: the count starts from zero and the assistant hears it from the system. */
export function unblockChat(s: Row, by: string) {
  run('UPDATE chat_sessions SET blocked_at=0, offtopic=0, updated_at=? WHERE id=?', Date.now(), s.id);
  addMsg(s.id, { role: 'system', content: 'الفريق رجّع فتح هالمحادثة. كمّل مع الزبون بلطف بخصوص طلبه.' }, null);
  if (!s.sandbox) audit(s.workspace_id, by, 'chat.unblock', s.order_number);
}

const current = (id: string) => get('SELECT * FROM chat_sessions WHERE id=?', id)!;

/** The team may have confirmed or cancelled the order from the OMS while the customer was away. */
async function noticeOutsideChange(s: Row, addon: string, emit: Emit) {
  const before = JSON.parse(s.order_json) as ChatOrder;
  let order: ChatOrder;
  try { order = await doorFor(s, addon).order(); } catch { return; }
  saveOrder(s.id, order);
  if (order.confirmationStatus === before.confirmationStatus) return;
  const mine = s.state === 'CONFIRMED' || s.state === 'REJECTED';
  if (!mine && order.confirmationStatus === 'CONFIRMED') setState(s.id, 'CONFIRMED');
  if (!mine && (order.confirmationStatus === 'CANCELLED' || order.confirmationStatus === 'REJECTED')) setState(s.id, 'REJECTED');
  addMsg(s.id, { role: 'system', content: `حالة الطلب ${order.orderNumber} صارت ${order.confirmationStatus} من فريق الطلبات خارج هالمحادثة. احكي للزبون بلطف إذا بيلزم، وما تعيد تأكيد أو إلغاء.` }, null);
  emit('order', publicOrder(order));
}

async function converse(ctx: Ctx) {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    ctx.emit('start', {});
    const reply = await complete(history(ctx.s), current(ctx.s.id).mode === 'intake' ? INTAKE_TOOLS : TOOLS, (t) => ctx.emit('delta', { t }));
    // A tool call cut off by the length limit is never run, and never kept: an unanswered call breaks the next request.
    const calls = reply.finish === 'length' ? [] : reply.toolCalls;
    if (!reply.content && !calls.length) {
      addMsg(ctx.s.id, { role: 'assistant', content: BLANK }, BLANK, ['بدي أحكي مع موظف']);
      ctx.emit('bubble', { text: BLANK, quick: ['بدي أحكي مع موظف'] });
      return;
    }
    const { text, quick } = splitQuick(reply.content);
    addMsg(ctx.s.id, { role: 'assistant', content: reply.content || null, ...(calls.length ? { tool_calls: calls } : {}) }, text || null, quick);
    if (text) ctx.emit('bubble', { text, quick });
    if (!calls.length) return;
    for (const c of calls) {
      ctx.emit('tool', { name: c.function.name });
      let r: ToolOut;
      try { r = await runTool(c.function.name, JSON.parse(c.function.arguments || '{}'), ctx); }
      catch (e) { r = { error: e instanceof SyntaxError ? 'The tool arguments were not valid JSON. Call the tool again with valid arguments.' : `tool failed: ${e instanceof Error ? e.message : 'unknown'}` }; }
      // For the owner's test screen: what was asked and what came back. The customer's page ignores it.
      ctx.emit('tool_done', { name: c.function.name, args: c.function.arguments.slice(0, 400), ok: !r.error, error: r.error ?? '' });
      addMsg(ctx.s.id, { role: 'tool', tool_call_id: c.id, content: JSON.stringify(r.error ? { error: r.error } : r.data) }, null);
    }
  }
}

// ── tools ──
type ToolOut = { data?: unknown; error?: string };
const none = z.object({}).passthrough();
/** One variant id per piece (sizes, colours), contract §8. */
const UNITS = z.array(z.string().min(1).max(64)).min(1).max(60);
const SCHEMAS = {
  get_order_details: none,
  get_product_information: none,
  update_delivery_address: z.object({ city: z.string().trim().min(2).max(60), address: z.string().trim().min(5).max(200) }),
  update_order_quantity: z.object({ offer_id: z.string().min(1).max(64), units: UNITS.optional() }),
  calculate_order_total: z.object({ offer_id: z.string().max(64).optional(), city: z.string().max(60).optional(), units: UNITS.optional() }),
  request_order_confirmation: z.object({ customer_words: z.string().trim().min(1).max(MAX_LEN) }),
  request_order_cancellation: z.object({ reason: z.string().trim().min(1).max(300), customer_words: z.string().trim().min(1).max(MAX_LEN) }),
  schedule_callback: z.object({ when: z.string().max(120).optional(), note: z.string().max(300).optional() }),
  transfer_to_human: z.object({ reason: z.string().trim().min(1).max(300) }),
  record_order_details: z.object({ details: z.string().trim().min(1).max(500) }),
  list_cities: none,
  place_order: z.object({
    full_name: z.string().trim().min(2).max(80), phone: z.string().trim().min(6).max(25), city: z.string().trim().min(2).max(60),
    address: z.string().trim().min(5).max(200), offer_id: z.string().min(1).max(64), notes: z.string().trim().max(500).optional(),
    customer_words: z.string().trim().min(1).max(MAX_LEN), units: UNITS.optional(),
  }),
  end_chat_session: none,
  send_images: z.object({ kind: z.enum(['product', 'review']), count: z.coerce.number().int().min(1).max(IMAGES_PER_SEND).optional() }),
} as const;

/** The model's words for the pieces it chose, for its own summary: «S · أسود، M · كحلي». */
const unitLabels = (o: ChatOrder | OmsProduct | null, ids: string[]) => {
  const vr = o ? variantsOf(o) : null;
  return vr ? ids.map((id) => comboById(vr, id)?.label ?? id) : ids;
};
/** For the model: a product's options and every combination it can pick, by id. */
const variantsForModel = (vr: OmsVariants | null) => (vr ? {
  options: vr.options.map((o) => ({ name: o.name, values: o.values.map((x) => x.label) })),
  combinations: vr.combinations.map((c) => ({ variant_id: c.id, label: c.label, in_stock: c.available, ...(c.priceDelta ? { price_delta_per_piece: c.priceDelta } : {}) })),
  rule: 'One variant_id per piece of the chosen offer (its quantity pieces). Only in_stock combinations can be chosen.',
} : undefined);

/** For the model: which pictures it can still send for this product. Counts only, never a link. */
function photosForModel(s: Row, productId: string) {
  const c = photoCounts(s.workspace_id, productId, s.id);
  if (!c.product.total && !c.review.total) return { product: 0, review: 0, note: 'No photos for this product: do not offer photos.' };
  return { product: c.product.unsent, review: c.review.unsent, note: `Photos you can still send with send_images: "product" (${KIND_AR.product}) and "review" (${KIND_AR.review}). Ones already sent are not counted.` };
}

function omsFail(e: unknown): ToolOut {
  if (e instanceof OmsRejected || e instanceof SandboxRefused) return { error: `OMS refused (${e.status}): ${e.body.error}${e.body.fieldErrors ? ` ${JSON.stringify(e.body.fieldErrors)}` : ''}` };
  return { error: 'The order system is not reachable right now. Nothing was changed. Do not say it worked; offer to try again in a minute or to have the team call.' };
}

function changed(ctx: Ctx, order: ChatOrder) {
  saveOrder(ctx.s.id, order);
  // Everything said before this point is about the old order: the customer must hear the new one before confirming.
  run('UPDATE chat_sessions SET changed_msg=(SELECT COALESCE(MAX(id),0) FROM chat_messages WHERE session_id=?) WHERE id=?', ctx.s.id, ctx.s.id);
  ctx.emit('order', publicOrder(order));
}

// Test chats never reach the team or the audit log.
/**
 * «طلبات المساعد تصل جديدة» (settings): the customer's yes in the chat stays a yes in the chat. The order reaches the
 * order system as a plain new order and the confirmation team confirms it by phone; the chat never confirms it.
 */
const confirmsAsNew = (s: Row): boolean => { try { return !!JSON.parse(get('SELECT settings FROM workspaces WHERE id=?', s.workspace_id)?.settings ?? '{}').botConfirmsAsNew; } catch { return false; } };
const AS_NEW_NOTE = "Noted the customer's yes. By this store's choice the order stays a new order in the order system and the team calls to confirm it. Tell the customer warmly that the team will call shortly to confirm; do not say it is confirmed.";
const teamNote = (s: Row, line: string) => { if (!s.sandbox) notifyText(s.workspace_id, rowStore(s), `${line}\nرقم الطلب: ${esc(s.order_number)}`); };

async function runTool(name: string, input: unknown, ctx: Ctx): Promise<ToolOut> {
  const schema = SCHEMAS[name as keyof typeof SCHEMAS];
  if (!schema) return { error: `unknown tool ${name}` };
  const p = schema.safeParse(input);
  if (!p.success) return { error: `invalid input: ${p.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` };
  const v = p.data as Record<string, string | undefined>;
  const units = (p.data as { units?: string[] }).units;
  const { s, addon } = ctx;
  const door = doorFor(s, addon);
  const oms = omsFor(rowStore(s));
  // The conversation's page decides which offers exist here: its hidden ones only where «إظهار العرض المخفي» is on.
  const hidden = pageShowsHidden(s.page_id);
  const order = (): ChatOrder => JSON.parse(current(s.id).order_json);
  /** An offer id the model may use: one the page sells (or, when the product cannot be read now, one the order lists and the OMS does not mark hidden). */
  const sellable = async (offerId: string, productId: string, listed: ChatOrder['offers']): Promise<boolean> => {
    const p = productId ? await oms.product(productId, hidden).catch(() => null) : null;
    if (p) return p.offers.some((x) => x.id === offerId);
    return listed.some((x) => x.id === offerId && (hidden || (x as { hidden?: boolean }).hidden !== true));
  };
  const NOT_SOLD = 'Unknown offer id: use one of the offers from get_product_information (or the order\'s "offers").';
  const log = (action: string, detail?: unknown) => { if (!s.sandbox) audit(s.workspace_id, 'المساعد الذكي', action, s.order_number, detail); };

  switch (name) {
    case 'get_order_details': {
      let o: ChatOrder;
      try { o = await door.order(); } catch (e) { return omsFail(e); }
      saveOrder(s.id, o);
      run('UPDATE chat_sessions SET details_at=? WHERE id=?', Date.now(), s.id);
      const product = o.items[0] ? await oms.product(o.items[0].productId, hidden).catch(() => null) : null;
      const geo = product ? await oms.geo(product.country).catch(() => null) : null;
      return { data: { order: o, cities: geo?.regions.map((r) => r.name) ?? [] } };
    }
    case 'get_product_information': {
      const id = order().items[0]?.productId;
      const p = id ? await oms.product(id, hidden).catch(() => null) : null;
      const owner = (id ? productInfoOf(s.workspace_id, id) : null) ?? pageInfoOf(s.page_id, !!s.sandbox);
      if (!p && !owner) return { error: 'Product information is not available right now. Offer transfer_to_human for product questions.' };
      return { data: {
        ...(p ? { name: p.name, description: p.description, store: p.storeName, currency: p.currency, offers: p.offers.map((o) => ({ id: o.id, name: o.name, quantity: piecesOf(o), price: o.price, deliveryIncluded: o.deliveryIncluded })) } : {}),
        ...(p && variantsOf(p) ? { variants: variantsForModel(variantsOf(p)) } : {}),
        // Written by the store owner for this page: approved to tell customers. Prices still come only from the offers.
        ...(owner ? { from_store_owner: owner } : {}),
        photos: photosForModel(s, id ?? ''),
      } };
    }
    case 'send_images': {
      // Only the library's pictures of this chat's product (the one get_product_information reads), never a link from the model.
      const kind = v.kind as MediaKind, productId = order().items[0]?.productId ?? '';
      const picked = pickImages(s.workspace_id, productId, kind, Number((p.data as { count?: number }).count ?? 3), s.id);
      if ('error' in picked) {
        return { error: picked.error === 'none' ? `There are no ${kind} photos for this product in the store's library. Tell the customer plainly you don't have such photos to share here, and keep helping; never promise or describe photos.`
          : picked.error === 'all_sent' ? `Every ${kind} photo of this product was already sent in this chat. Don't send them again; say these are all you have.`
          : 'Enough photos were sent in this chat already. Continue without sending more.' };
      }
      const imgs = picked.images, placeholder = imagesPlaceholder(imgs.length, kind);
      const rowId = addMsg(s.id, { role: 'assistant', content: placeholder }, placeholder, [], null, imgs);
      ctx.emit('images', { id: rowId, images: publicImages(imgs) });
      log('chat.images', { kind, n: imgs.length });
      return { data: {
        ok: true, sent: imgs.length, kind, captions: imgs.map((i) => i.caption).filter(Boolean), more_available: photoCounts(s.workspace_id, productId, s.id)[kind].unsent,
        note: `${placeholder} The customer sees them now in the chat. Write one short line about them using only their captions; never claim a review says something it does not.`,
      } };
    }
    case 'update_delivery_address': {
      try {
        const r = await door.action('address', { city: v.city, address: v.address }, `chat-address:${s.id}:${ctx.userMsgId}:${sha256(`${v.city}|${v.address}`).slice(0, 16)}`);
        changed(ctx, r.order); log('chat.address', { city: v.city });
        return { data: { ok: true, order: r.order } };
      } catch (e) { return omsFail(e); }
    }
    case 'update_order_quantity': {
      // Sizes and colours: one variant id per piece of the offer, which may be the current one to change only the choices (§8).
      const o = order(), vr = variantsOf(o);
      const target = o.offers.find((x) => x.id === v.offer_id);
      // The order's own offer stays choosable (to set its pieces); another one must be an offer this page sells.
      if (v.offer_id !== o.items[0]?.offerId && !(await sellable(v.offer_id!, o.items[0]?.productId ?? '', o.offers))) return { error: NOT_SOLD };
      if (units && !vr) return { error: 'This product has no sizes or colours: call again without units.' };
      if (vr && units && target && units.length !== piecesOf(target)) return { error: `This offer has ${piecesOf(target)} piece(s): pass exactly ${piecesOf(target)} variant ids in units, paid pieces first then free ones.` };
      if (vr && !units && o.items[0]?.units?.length) return { error: `This order has a size/colour per piece, so the new offer needs one for each of its ${target ? piecesOf(target) : ''} pieces: ask the customer, then call again with units.` };
      try {
        const r = await door.action('offer', { offerId: v.offer_id, ...(units ? { units: units.map((variantId) => ({ variantId })) } : {}) }, `chat-offer:${s.id}:${v.offer_id}:${ctx.userMsgId}${units ? `:${sha256(units.join(',')).slice(0, 16)}` : ''}`);
        changed(ctx, r.order); log('chat.offer', { offerId: v.offer_id, ...(units ? { units: unitLabels(r.order, units) } : {}) });
        return { data: { ok: true, order: r.order } };
      } catch (e) { return omsFail(e); }
    }
    case 'calculate_order_total': {
      const o = order();
      const item = o.items[0];
      if (!item) return { error: 'The order has no line to price.' };
      const intake = current(s.id).mode === 'intake';
      if (intake && (!v.offer_id || !v.city)) return { error: 'Give both offer_id and city to price the order.' };
      // Sizes and colours are priced too (§3): the pieces given, or the order's own when only the city changes.
      const sameOffer = !v.offer_id || v.offer_id === item.offerId;
      if (!sameOffer && !(await sellable(v.offer_id!, item.productId, o.offers))) return { error: NOT_SOLD };
      const pieces = units ?? (!intake && sameOffer && item.units?.length ? item.units.map((u) => u.variantId) : undefined);
      try {
        const q = await oms.quote({ productId: item.productId, offerId: v.offer_id || item.offerId, city: v.city || o.customer.city, ...(pieces ? { units: pieces } : {}) });
        if (intake) {
          // The amount the customer must hear in the summary before the order can be placed.
          run('UPDATE chat_sessions SET quote=?, changed_msg=(SELECT COALESCE(MAX(id),0) FROM chat_messages WHERE session_id=?) WHERE id=?', JSON.stringify({ offer_id: v.offer_id, city: v.city, cod: q.cod, ...(units ? { units } : {}) }), s.id, s.id);
        }
        if (pieces && variantsOf(o)) return { data: { ...q, pieces: unitLabels(o, pieces) } };
        return { data: q };
      } catch (e) { return omsFail(e); }
    }
    case 'list_cities': {
      const p = await oms.product(order().items[0]?.productId ?? '', hidden).catch(() => null);
      const geo = p ? await oms.geo(p.country).catch(() => null) : null;
      return geo ? { data: { cities: geo.regions.map((r) => r.name) } } : { error: 'The list of cities is not available right now.' };
    }
    case 'place_order': {
      const now = current(s.id);
      if (now.mode !== 'intake') return { error: 'The order is already placed. Continue with the order as it is.' };
      // A phone number or a name heard by voice can come out wrong (the owner, 31/12: ordering stays in writing).
      if (ctx.fromCall) return { error: 'Not placed: an order is never placed from a voice call. Ask the customer to write their name, phone number, city and address here (or fill the form on the page).' };
      const q = (() => { try { return JSON.parse(now.quote ?? 'null'); } catch { return null; } })() as { offer_id: string; city: string; cod: number; units?: string[] } | null;
      if (!q || q.offer_id !== v.offer_id || q.city !== v.city || (q.units ?? []).join(',') !== (units ?? []).join(',')) return { error: 'Not yet: call calculate_order_total with this exact offer_id, city and units, then summarise the order with that amount and ask for a clear yes.' };
      const spoke = all(`SELECT shown FROM chat_messages WHERE session_id=? AND role='assistant' AND shown IS NOT NULL AND id>? AND id<?`, s.id, now.changed_msg, ctx.userMsgId)
        .some((m) => mentionsAmount(m.shown, q.cod));
      if (!spoke) return { error: 'Not yet: the customer has not seen the amount payable. Send the full summary with the amount from calculate_order_total and ask for a clear yes.' };
      if (!said(ctx.userText, v.customer_words!) || !explicitYes(ctx.userText)) return { error: "Not placed: the customer's latest message is not a clear yes to the summary. Ask them plainly." };
      const asNew = confirmsAsNew(s);
      if (s.sandbox) {
        // A test chat never writes an order: it shows what would happen.
        run(`UPDATE chat_sessions SET mode='confirm' WHERE id=?`, s.id);
        if (asNew) {
          setState(s.id, 'WAITING_FOR_CUSTOMER', `, outcome='agreed'`);
          return { data: { ok: true, orderNumber: 'TEST-ORDER', confirmed: false, note: `Test chat: nothing was sent to the order system. ${AS_NEW_NOTE}` } };
        }
        setState(s.id, 'CONFIRMED', `, outcome='confirmed', confirmed_at=${Date.now()}`);
        return { data: { ok: true, orderNumber: 'TEST-ORDER', confirmed: true, note: 'Test chat: nothing was sent to the order system.' } };
      }
      const r = await placeChatOrder(now, { full_name: v.full_name!, phone: v.phone!, city: v.city!, address: v.address!, offer_id: v.offer_id!, notes: v.notes, ...(units ? { units } : {}) });
      if (r.kind === 'refused') return { error: r.error };
      if (r.kind === 'rejected') return { error: `The order system refused: ${r.body.error}${r.body.fieldErrors ? ` ${JSON.stringify(r.body.fieldErrors)}` : ''}. Fix it with the customer and try again.` };
      if (r.kind === 'in_flight') return { error: 'The order is being sent; wait a moment and do not place it again.' };
      if (r.kind === 'held') {
        run(`UPDATE chat_sessions SET mode='placed' WHERE id=?`, s.id);
        setState(s.id, 'CLOSED', `, outcome='held'`);
        return { data: { ok: true, note: r.receipt.held === 'test' ? 'Registered as a test order: it does not go to the team.' : 'This customer already has a recent order for this product; the team will contact them. Tell them warmly.' } };
      }
      if (r.kind === 'queued') {
        run(`UPDATE chat_sessions SET mode='placed' WHERE id=?`, s.id);
        setState(s.id, 'WAITING_FOR_CUSTOMER', `, outcome='placed'`);
        ctx.emit('placed', { queued: true });
        return { data: { ok: true, queued: true, note: 'Received; the order number comes shortly and the team will confirm by phone.' } };
      }
      // Placed: from here the chat is about this order, and the customer's clear yes confirms it in the OMS.
      const row = get('SELECT id FROM orders WHERE idem=?', `chat:${s.id}`);
      run(`UPDATE chat_sessions SET mode='confirm', order_id=?, order_number=? WHERE id=?`, row?.id ?? '', r.receipt.orderNumber, s.id);
      const fresh = current(s.id);
      ctx.emit('placed', { orderNumber: r.receipt.orderNumber, total: r.receipt.total, currency: r.receipt.currency, eventId: r.receipt.eventId });
      const addon = r.receipt.addonToken ?? '';
      if (asNew) {
        // Placed and left new: the team confirms it by phone.
        try { saveOrder(s.id, await doorFor(fresh, addon).order()); } catch { /* the order exists; its details follow */ }
        setState(s.id, 'WAITING_FOR_CUSTOMER', `, outcome='agreed'`);
        log('chat.placed_as_new');
        teamNote(fresh, '🆕 طلب جديد من محادثة صفحة المنتج — الزبون وافق بالمحادثة، وبانتظار تأكيدكم');
        return { data: { ok: true, orderNumber: r.receipt.orderNumber, confirmed: false, note: AS_NEW_NOTE } };
      }
      let confirmed: ChatOrder | null = null;
      try {
        const c = await doorFor(fresh, addon).action('confirm', {}, `chat-confirm:${s.id}`);
        if (c.order?.confirmationStatus === 'CONFIRMED') confirmed = c.order;
        saveOrder(s.id, c.order);
      } catch { try { saveOrder(s.id, await doorFor(fresh, addon).order()); } catch { /* the order exists; its details follow */ } }
      if (confirmed) {
        setState(s.id, 'CONFIRMED', `, outcome='confirmed', confirmed_at=${Date.now()}`);
        teamNote(fresh, '✅ طلب جديد من محادثة صفحة المنتج، ومؤكد من الزبون');
        ctx.emit('confirmed', publicOrder(confirmed));
      }
      return { data: { ok: true, orderNumber: r.receipt.orderNumber, confirmed: !!confirmed, note: confirmed ? 'Placed and confirmed.' : 'Placed; the team will confirm it by phone.' } };
    }
    case 'request_order_confirmation': {
      const now = current(s.id);
      if (now.state === 'CONFIRMED') return { data: { ok: true, already: true, order: order() } };
      if (!now.details_at) return { error: 'Not yet: call get_order_details and review the order with the customer first.' };
      // The OMS refuses it too (409 UNITS_REQUIRED): a product with sizes or colours needs a choice per piece first.
      const held = JSON.parse(now.order_json) as ChatOrder;
      if (variantsOf(held) && !held.items[0]?.units?.length) return { error: 'Not yet: this product has sizes/colours and the order has no choice per piece. Ask the customer for each piece, then call update_order_quantity with the current offer_id and units, then summarise again.' };
      // The customer must have read the amount they will pay, as it stands after the last change.
      const cod = (JSON.parse(now.order_json) as ChatOrder).cod;
      const spoke = all(`SELECT shown FROM chat_messages WHERE session_id=? AND role='assistant' AND shown IS NOT NULL AND id>? AND id<?`, s.id, now.changed_msg, ctx.userMsgId)
        .some((m) => mentionsAmount(m.shown, cod));
      if (!spoke) return { error: 'Not yet: the customer has not been told the current amount payable. Summarise the current order (items, amount payable on delivery, delivery fee, address) and ask for confirmation again.' };
      if (!said(ctx.userText, v.customer_words!) || !explicitYes(ctx.userText)) {
        log('chat.confirm_refused', { reason: 'not explicit' });
        return { error: 'Not confirmed: the customer\'s latest message is not a clear, unconditional yes to confirming. Ask them plainly whether to confirm the order.' };
      }
      if (confirmsAsNew(s)) {
        // The yes is kept here and told to the team once; the order stays new in the order system.
        if (now.outcome !== 'agreed') {
          setState(s.id, 'WAITING_FOR_CUSTOMER', `, outcome='agreed'`);
          log('chat.agreed_as_new');
          teamNote(s, '👍 زبون وافق على طلبه بمحادثة سارة — الطلب باقي جديد، أكّدوه بالهاتف');
        }
        return { data: { ok: true, confirmed: false, note: AS_NEW_NOTE } };
      }
      setState(s.id, 'CONFIRMATION_PENDING'); ctx.emit('state', { state: 'CONFIRMATION_PENDING' });
      let r: { order: ChatOrder; already?: boolean };
      try { r = await door.action('confirm', {}, `chat-confirm:${s.id}`); } catch (e) { log('chat.confirm_failed'); return omsFail(e); }
      if (r.order?.confirmationStatus !== 'CONFIRMED') { log('chat.confirm_failed', { status: r.order?.confirmationStatus }); return { error: 'The order system did not confirm the order. Do not say it is confirmed; offer to have the team call.' }; }
      saveOrder(s.id, r.order);
      setState(s.id, 'CONFIRMED', `, outcome='confirmed', confirmed_at=${Date.now()}`);
      log('chat.confirmed', { already: !!r.already });
      if (!r.already) teamNote(s, '✅ زبون أكّد طلبه بمحادثة سارة');
      ctx.emit('confirmed', publicOrder(r.order));
      return { data: { ok: true, order: r.order } };
    }
    case 'request_order_cancellation': {
      // Never from what a call's transcription heard (the owner, 31/12: the call confirms and edits, it does not cancel).
      if (ctx.fromCall) return { error: 'Not cancelled: an order is never cancelled from a voice call. If the customer wants to cancel, ask them to write it here in the chat.' };
      if (!said(ctx.userText, v.customer_words!) || !explicitCancel(ctx.userText)) return { error: 'Not cancelled: the customer\'s latest message is not a clear wish to cancel. Ask them.' };
      try {
        const r = await door.action('cancel', { reason: v.reason }, `chat-cancel:${s.id}`);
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
        await door.action('follow-up', { kind: 'callback', note, ...(v.when ? { when: v.when } : {}) }, `chat-callback:${s.id}:${ctx.userMsgId}`);
        if (OPEN.has(current(s.id).state)) setState(s.id, 'CALLBACK_REQUESTED', `, outcome='callback'`);
        log('chat.callback', { when: v.when });
        teamNote(s, `📞 زبون طلب اتصال من محادثة سارة\n${esc(note)}`);
        return { data: { ok: true } };
      } catch (e) { return omsFail(e); }
    }
    case 'transfer_to_human': {
      if (current(s.id).mode !== 'confirm') {
        // No order to put a follow-up on: the team hears it directly, with the contact the assistant asked for.
        if (OPEN.has(current(s.id).state)) setState(s.id, 'HUMAN_HANDOFF', `, outcome='human'`);
        log('chat.human', { reason: v.reason });
        teamNote(s, `🙋 زائر من صفحة منتج بدو موظف\n${esc(v.reason)}`);
        return { data: { ok: true, note: 'The team has been told and will call them.' } };
      }
      try {
        await door.action('follow-up', { kind: 'human', note: v.reason }, `chat-human:${s.id}:${ctx.userMsgId}`);
        if (OPEN.has(current(s.id).state)) setState(s.id, 'HUMAN_HANDOFF', `, outcome='human'`);
        log('chat.human', { reason: v.reason });
        teamNote(s, `🙋 زبون بدو موظف (محادثة سارة)\nالسبب: ${esc(v.reason)}`);
        return { data: { ok: true, note: 'A team member will contact the customer by phone soon.' } };
      } catch (e) { return omsFail(e); }
    }
    case 'record_order_details': {
      // Size, colour, model…: kept on the conversation and sent to the team, who put it on the order.
      run('UPDATE chat_sessions SET details=?, updated_at=? WHERE id=?', v.details, Date.now(), s.id);
      log('chat.details', { details: v.details });
      teamNote(s, `📝 تفاصيل الطلب من الزبون: ${esc(v.details)}`);
      ctx.emit('details', { details: v.details });
      return { data: { ok: true, saved: v.details, note: 'Saved and sent to the team. Repeat the details in your summary before confirming.' } };
    }
    case 'end_chat_session':
      ctx.close = true;
      return { data: { ok: true } };
  }
  return { error: 'unhandled' };
}
