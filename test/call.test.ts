// «مكالمة سارة» end to end: a real server process, the mock OMS, a scripted model, and a stand-in RADD that speaks
// as the voice model would (its events, its transcripts, silent audio). No real call, customer or money is reached.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { CALL_LABEL } from '../src/shared/call.ts';

const PORT = 4911, OMS = 4912, AI = 4913, RADD = 4914;
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`, RADD_URL = `http://localhost:${RADD}`;
const RADD_KEY = `radd_${randomBytes(24).toString('base64url')}`;
const dir = mkdtempSync(join(tmpdir(), 'zp-call-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: 'k'.repeat(32), OMS_API_SECRET: 's'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', META_GRAPH_BASE: `http://localhost:${AI}`, TIKTOK_EVENTS_BASE: `http://localhost:${AI}/tt`, SNAP_EVENTS_BASE: `http://localhost:${AI}/snap`, GOOGLE_COLLECT_BASE: `http://localhost:${AI}/ga`,
  ZP_LEAD_QUIET_MS: '0', ZP_JOB_MS: '300', TRUST_PROXY: 'true', TELEGRAM_API_BASE: `http://localhost:${AI}/tg`,
  AI_API_KEY: 'zk-test-key-never-leaves-the-server', AI_BASE_URL: `http://localhost:${AI}/ai/v1`, AI_MODEL: '', ATTRIBUTION_COOKIE_DAYS: '5', ZP_CHAT_PULL_MS: '300', ZP_CHAT_NO_DOOR_MS: '1500',
};

// ── the scripted model (OpenAI-compatible, streamed) ──
type Reply = { text?: string; tools?: { name: string; input: object }[] };
const script: Reply[] = [];
const modelCalls: any[] = [];
const sse = (r: Reply) => {
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  let out = chunk({ role: 'assistant', content: '' });
  if (r.text) out += chunk({ content: r.text });
  (r.tools ?? []).forEach((t, i) => { out += chunk({ tool_calls: [{ index: i, id: `call_${modelCalls.length}_${i}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.input) } }] }); });
  return out + chunk({}, r.tools?.length ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n';
};

// ── the stand-in RADD: its live door, as serve.py answers it ──
const raddStarts: any[] = [];
const raddAudio: string[] = [];
let raddHeard = '';     // what the customer «says» once their sound arrives
let raddSays = '';      // what the voice model says when asked to speak
let raddAuthFails = 0;
let ai: Server, radd: Server;
const procs: ChildProcess[] = [];
let cookie = '';

async function waitFor(fn: () => Promise<boolean>, ms = 8000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie, ...(init.headers ?? {}) } });
let ip = 0;
const ipHdr = () => ({ 'x-forwarded-for': `10.7.${Math.floor(++ip / 250)}.${ip % 250}` });

before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  ai = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    if (!req.url!.startsWith('/ai/')) { res.end(JSON.stringify({ ok: true, result: true, events_received: 1 })); return; }
    if (req.url === '/ai/v1/models') { res.end(JSON.stringify({ object: 'list', data: [{ id: 'glm-test', object: 'model' }] })); return; }
    const body = JSON.parse(b || '{}');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (String(body.messages?.[0]?.content ?? '').startsWith('You label one customer message')) { res.end(sse({ text: 'ON' })); return; }
    modelCalls.push(body);
    res.end(sse(script.shift() ?? { text: 'تمام' }));
  }); }).listen(AI);
  radd = createServer((_req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ noServer: true });
  radd.on('upgrade', (req, socket, head) => {
    if (req.url !== '/api/live' || req.headers.authorization !== `Bearer ${RADD_KEY}`) { raddAuthFails++; socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let heard = false;
      ws.on('message', (raw) => {
        const ev = JSON.parse(raw.toString());
        if (ev.type === 'radd.start') {
          raddStarts.push(ev);
          ws.send(JSON.stringify({ type: 'radd.connected', model: 'gemini-live-1' }));
          ws.send(JSON.stringify({ type: 'session-created' }));
        } else if (ev.type === 'response-create') {
          const half = Math.ceil(raddSays.length / 2);
          ws.send(JSON.stringify({ type: 'audio-transcript-delta', delta: raddSays.slice(0, half) }));
          ws.send(JSON.stringify({ type: 'audio-delta', delta: Buffer.alloc(960).toString('base64') }));
          ws.send(JSON.stringify({ type: 'audio-transcript-delta', delta: raddSays.slice(half) }));
          ws.send(JSON.stringify({ type: 'response-done' }));
        } else if (ev.type === 'input-audio-append') {
          raddAudio.push(ev.audio);
          if (!heard && raddHeard) { heard = true; ws.send(JSON.stringify({ type: 'input-transcription-completed', transcript: raddHeard })); }
        }
      });
    });
  });
  radd.listen(RADD);
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok, 15000);
  cookie = (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
});
after(() => { procs.forEach((p) => p.kill()); ai.close(); radd.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

// ── a page with Sarah, and an order on it ──
let slug = '';
async function chatPage() {
  if (slug) return slug;
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل مع مكالمة', slug: 'honey-call', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiChat: true } : s));
  assert.equal((await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  slug = c.slug;
  return slug;
}
type Chat = { id: string; token: string; orderNumber: string };
async function newChat(): Promise<Chat> {
  const body = { full_name: 'أحمد علي', phone: `079${String(Math.floor(1e6 + Math.random() * 8e6))}`, alt_phone: '', address: 'شارع المدينة 5', city: 'عمّان', notes: '', offerId: 'of-h2', website: '', ms: 5000, variant: 'a', attr: {} };
  const r = await j(await fetch(`${BASE}/lp-api/order/${await chatPage()}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify(body) }));
  assert.ok(r.chat, JSON.stringify(r));
  return { ...r.chat, orderNumber: r.orderNumber };
}
const view = async (ch: Chat) => j(await fetch(`${BASE}/lp-api/chat/${ch.id}`, { headers: { 'x-chat-token': ch.token, ...ipHdr() } }));
const mockOrder = async (n: string) => ((await j(await fetch(`${MOCK}/__mock/orders`))).orders as any[]).find((o) => o.orderNumber === n);

/** Opens a call as the customer's browser does; collects what the server sends until it closes the line. */
function dial(ch: Chat, opts: { token?: string; origin?: string; onReady?: (ws: WebSocket) => void } = {}) {
  return new Promise<{ msgs: any[]; refused?: number }>((done) => {
    const msgs: any[] = [];
    const ws = new WebSocket(`ws://localhost:${PORT}/lp-api/chat/${ch.id}/call`, ['zc-call', `t.${opts.token ?? ch.token}`], { headers: { origin: opts.origin ?? BASE, ...ipHdr() } });
    ws.on('unexpected-response', (_q, res) => { done({ msgs, refused: res.statusCode }); });
    ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); msgs.push(m); if (m.t === 'ready') opts.onReady?.(ws); });
    ws.on('close', () => done({ msgs }));
    ws.on('error', () => {});
  });
}
const speak = (ws: WebSocket) => ws.send(JSON.stringify({ t: 'audio', d: Buffer.alloc(1920).toString('base64') }));

test('call settings: owner only, the key write-only, the test reaches RADD without opening a voice session', async () => {
  const v0 = await j(await admin('/settings/radd'));
  assert.equal(v0.keySet, false); assert.equal(v0.enabled, false);
  assert.equal((await admin('/settings/radd', { method: 'PUT', body: JSON.stringify({ url: RADD_URL, key: 'not-a-radd-key', enabled: true }) })).status, 400);
  assert.equal((await admin('/settings/radd', { method: 'PUT', body: JSON.stringify({ url: 'ftp://x', key: RADD_KEY, enabled: true }) })).status, 400);
  const bad = await j(await admin('/settings/radd/test', { method: 'POST', body: JSON.stringify({ url: RADD_URL, key: `radd_${'x'.repeat(30)}` }) }));
  assert.equal(bad.ok, false); assert.match(bad.error, /رفض المفتاح/);
  const ok = await j(await admin('/settings/radd/test', { method: 'POST', body: JSON.stringify({ url: RADD_URL, key: RADD_KEY }) }));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(raddStarts.length, 0, 'the test opened no voice session');
  // Off until switched on: no button anywhere.
  const ch = await newChat();
  assert.equal((await view(ch)).call, false);
  const saved = await j(await admin('/settings/radd', { method: 'PUT', body: JSON.stringify({ url: `${RADD_URL}/`, key: RADD_KEY, enabled: true, voice: 'Kore' }) }));
  assert.equal(saved.keySet, true); assert.equal(saved.enabled, true); assert.equal(saved.url, RADD_URL);
  assert.equal(saved.last4, RADD_KEY.slice(-4));
  const again = await j(await admin('/settings/radd'));
  assert.ok(!JSON.stringify(again).includes(RADD_KEY) && !JSON.stringify(saved).includes(RADD_KEY), 'the key never comes back to the screen');
  // A save without a key keeps the saved one.
  assert.equal((await j(await admin('/settings/radd', { method: 'PUT', body: JSON.stringify({ url: RADD_URL, enabled: true, voice: 'Kore' }) }))).keySet, true);
  assert.equal((await admin('/settings/radd/test', { method: 'POST', body: '{}' })).status, 200);
});

test('call: offered in the chat right after the order; the model hears it may offer it', async () => {
  const ch = await newChat();
  const v = await view(ch);
  assert.equal(v.call, true);
  assert.ok(v.quick.includes(CALL_LABEL), JSON.stringify(v.quick));
  assert.ok(v.quick.length <= 4);
  script.push({ text: 'أهلين، كيف بقدر ساعدك؟' });
  const r = await fetch(`${BASE}/lp-api/chat/${ch.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-token': ch.token, ...ipHdr() }, body: JSON.stringify({ text: 'مرحبا', cid: randomUUID() }) });
  await r.text();
  assert.match(modelCalls.at(-1).messages[0].content, /Voice call[\s\S]*📞 نحكي بمكالمة/);
  assert.ok(!(await view(ch)).quick.includes(CALL_LABEL), 'once the customer wrote, the button comes from Sarah when she offers it');
});

test('call: Sarah speaks first, the customer agrees by voice, the chat confirms the order under the same gates', async () => {
  const ch = await newChat();
  const cod = (await view(ch)).order.cod;
  raddSays = `أهلين أحمد، معك سارة بخصوص طلبك ${ch.orderNumber}. عبوتين عسل، والمبلغ عند الاستلام ${cod} دينار لعمّان، شارع المدينة 5. منأكدلك الطلب؟`;
  raddHeard = 'إي أكدولي الطلب';
  script.push({ tools: [{ name: 'get_order_details', input: {} }] }, { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي أكدولي الطلب' } }] }, { text: 'تم تأكيد طلبك ✅ رح نجهزه للتوصيل.' });
  const audioBefore = raddAudio.length;
  const res = await dial(ch, { onReady: (ws) => { speak(ws); setTimeout(() => ws.send(JSON.stringify({ t: 'bye' })), 400); } });
  const types = res.msgs.map((m) => m.t);
  assert.ok(types.includes('ready') && types.includes('audio') && types.includes('say') && types.includes('heard') && types.includes('ended'), types.join(','));
  assert.ok(raddAudio.length > audioBefore, 'the microphone reached RADD');
  // What RADD was told: the same assistant, this order, the page's country Arabic — and nothing of the server's keys.
  const start = raddStarts.at(-1);
  assert.equal(start.voice, 'Kore'); assert.equal(start.dialect, 'الشامية'); assert.equal(start.lang, 'ar-Levantine');
  assert.ok(start.instructions.includes(ch.orderNumber) && start.instructions.includes('أحمد علي') && start.instructions.includes('You are سارة'));
  assert.ok(!JSON.stringify(start).includes('zk-test-key') && !JSON.stringify(start).includes(RADD_KEY));
  const chatEvs = res.msgs.filter((m) => m.t === 'chat');
  assert.deepEqual(chatEvs.filter((m) => m.ev === 'line').map((m) => m.data.role), ['assistant', 'user']);
  assert.ok(chatEvs.some((m) => m.ev === 'confirmed'), JSON.stringify(chatEvs.map((m) => m.ev)));
  assert.equal(chatEvs.at(-1).ev, 'done');
  assert.equal((await mockOrder(ch.orderNumber)).status, 'CONFIRMED');
  const v = await view(ch);
  assert.equal(v.state, 'CONFIRMED');
  assert.ok(v.messages.some((m: any) => m.role === 'user' && m.text === '📞 إي أكدولي الطلب'));
  assert.ok(v.messages.some((m: any) => m.role === 'assistant' && m.text.startsWith('📞 أهلين أحمد')));
  assert.equal(v.call, false, 'a confirmed order needs no call');
  const late = await dial(ch);
  assert.match(late.msgs.at(-1).message, /ما في داعي لمكالمة/);
});

test('call: no confirmation without the amount, no cancellation from a call, and the chat is held while it lasts', async () => {
  const ch = await newChat();
  raddSays = 'أهلين، معك سارة. كيف بقدر ساعدك؟';
  raddHeard = 'إي أكد الطلب، وبدي ألغي التاني';
  script.push({ tools: [{ name: 'get_order_details', input: {} }] }, { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي أكد الطلب' } }, { name: 'request_order_cancellation', input: { reason: 'من المكالمة', customer_words: 'بدي ألغي' } }] }, { text: 'تمام، خليني لخصلك الطلب.' });
  let busyText = 0;
  const res = await dial(ch, { onReady: async (ws) => {
    // A written message while the call holds the chat waits its turn.
    const r = await fetch(`${BASE}/lp-api/chat/${ch.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-token': ch.token, ...ipHdr() }, body: JSON.stringify({ text: 'مرحبا', cid: randomUUID() }) });
    busyText = (await r.text()).includes('عم ترد') ? 1 : 0;
    speak(ws); setTimeout(() => ws.send(JSON.stringify({ t: 'bye' })), 400);
  } });
  assert.equal(busyText, 1, 'no written turn during a call');
  assert.ok(res.msgs.some((m) => m.t === 'ended'));
  const o = await mockOrder(ch.orderNumber);
  assert.equal(o.status ?? 'NEW', 'NEW', 'neither confirmed (no amount said) nor cancelled (never from a call)');
  const tools = modelCalls.at(-1).messages.filter((m: any) => m.role === 'tool').slice(-2).map((m: any) => JSON.parse(m.content).error);
  assert.match(tools[0], /amount payable/); assert.match(tools[1], /never cancelled from a voice call/);
});

test('call: refused without the token, from another site, or past the limit; a silent call leaves nothing', async () => {
  const ch = await newChat();
  assert.match((await dial(ch, { token: 'x'.repeat(64) })).msgs.at(-1).message, /غير موجودة/);
  assert.equal((await dial(ch, { origin: 'https://evil.example' })).refused, 403);
  const before = (await view(ch)).messages.length;
  raddHeard = '';
  raddSays = 'أهلين';
  for (let i = 0; i < 3; i++) {
    const r = await dial(ch, { onReady: (ws) => setTimeout(() => ws.send(JSON.stringify({ t: 'bye' })), 150) });
    assert.ok(r.msgs.some((m) => m.t === 'ended'), `call ${i + 1}`);
  }
  assert.equal((await view(ch)).messages.length, before, 'the customer said nothing: nothing joins the chat');
  assert.match((await dial(ch)).msgs.at(-1).message, /حد المكالمات/);
  assert.equal((await view(ch)).call, false);
});

test('call now: «اتصل الآن» on the landing page, a call before any order answers about the product and never places an order', async () => {
  const s = await chatPage();
  const html = await (await fetch(`${BASE}/lp/${s}`)).text();
  assert.ok(html.includes('"pc":true') && html.includes('"cl":true'), 'the page offers the call beside the chat button');
  const ask = await j(await fetch(`${BASE}/lp-api/store-chat/${s}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ offerId: 'of-h2', variant: 'a' }) }));
  const ch: Chat = { id: ask.id, token: ask.token, orderNumber: '' };
  assert.equal((await view(ch)).call, true, 'a call can be had before ordering');
  raddSays = 'أهلين فيك، معك سارة. شو حابب تعرف عن العسل؟';
  raddHeard = 'بدي أطلب عبوتين، اسمي خالد ورقمي 0791234567 بعمّان';
  const ordersBefore = ((await j(await fetch(`${MOCK}/__mock/orders`))).orders as any[]).length;
  script.push({ tools: [{ name: 'place_order', input: { full_name: 'خالد', phone: '0791234567', city: 'عمّان', address: 'شارع المدينة 7', offer_id: 'of-h2', customer_words: 'بدي أطلب' } }] }, { text: 'تمام! اكتبلي هون اسمك ورقمك وعنوانك ومنسجّل طلبك 🌸' });
  const res = await dial(ch, { onReady: (ws) => { speak(ws); setTimeout(() => ws.send(JSON.stringify({ t: 'bye' })), 400); } });
  assert.ok(res.msgs.some((m) => m.t === 'ended'), res.msgs.map((m) => m.t).join(','));
  const start = raddStarts.at(-1);
  assert.match(start.instructions, /pressed «📞 اتصل الآن»/);
  assert.match(start.instructions, /cannot take the order on the call/);
  assert.ok(start.instructions.includes('of-h2') || start.instructions.includes('عبوت') || start.instructions.includes('price'), 'the offers are there');
  assert.equal(((await j(await fetch(`${MOCK}/__mock/orders`))).orders as any[]).length, ordersBefore, 'no order from a voice call');
  const err = modelCalls.at(-1).messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content).error).find(Boolean);
  assert.match(String(err), /never placed from a voice call/);
  const v = await view(ch);
  assert.ok(v.messages.some((m: any) => m.role === 'user' && m.text.startsWith('📞 بدي أطلب')));
});

test('call now: shown where Sarah is on even with «عندك سؤال؟» off; the chat opens only for the call', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل بلا سؤال', slug: 'honey-noask', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiChat: true, preChat: false } : s));
  assert.equal((await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  const html = await (await fetch(`${BASE}/lp/${c.slug}`)).text();
  assert.ok(!html.includes('"pc":true') && html.includes('"cl":true'), 'no «عندك سؤال؟», but «اتصل الآن»');
  const open = (call: boolean) => fetch(`${BASE}/lp-api/store-chat/${c.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ offerId: 'of-h2', variant: 'a', ...(call ? { call: true } : {}) }) });
  assert.equal((await open(false)).status, 404, 'a question chat stays off on this page');
  const r = await open(true);
  assert.equal(r.status, 200);
  const ch = await j(r);
  assert.equal((await view({ id: ch.id, token: ch.token, orderNumber: '' })).call, true);
});

test('call: switched off, the button and the door close; the key can be removed', async () => {
  await admin('/settings/radd', { method: 'PUT', body: JSON.stringify({ url: RADD_URL, enabled: false }) });
  assert.ok(!(await (await fetch(`${BASE}/lp/${await chatPage()}`)).text()).includes('"cl":true'), 'the page drops «اتصل الآن» at once');
  const ch = await newChat();
  assert.equal((await view(ch)).call, false);
  assert.ok(!(await view(ch)).quick.includes(CALL_LABEL));
  assert.match((await dial(ch)).msgs.at(-1).message, /مش متاحة/);
  const gone = await j(await admin('/settings/radd', { method: 'DELETE' }));
  assert.equal(gone.keySet, false);
});
