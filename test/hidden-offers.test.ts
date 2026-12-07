// «إظهار العرض المخفي»: a page lists the OMS's hidden offer («2 + 1 مجاناً») only when its own switch is on.
// End to end against a real server process and the mock OMS (contracts/oms-lp.v1.md §12).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4961, OMS = 4962, AI = 4963;
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`;
const dir = mkdtempSync(join(tmpdir(), 'zp-hidden-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: 'k'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', TRUST_PROXY: 'true',
  AI_API_KEY: 'zk-test-key', AI_BASE_URL: `http://localhost:${AI}/v1`, AI_MODEL: '', ZP_CHAT_PULL_MS: '300', ZP_CHAT_NO_DOOR_MS: '1500',
};
const HIDDEN = 'of-h-rescue', HIDDEN_NAME = '2 + 1 مجاناً', BADGE = '<span class="tag">عرض خاص</span>';

// A small OpenAI-compatible model: each request gets the next scripted reply (tool calls or text), streamed.
type Reply = { text?: string; tools?: { name: string; input: object }[] };
const script: Reply[] = [];
const aiCalls: any[] = [];
function sse(r: Reply): string {
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  let out = chunk({ role: 'assistant', content: '' });
  if (r.text) out += chunk({ content: r.text });
  (r.tools ?? []).forEach((t, i) => { out += chunk({ tool_calls: [{ index: i, id: `call_${aiCalls.length}_${i}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.input) } }] }); });
  return out + chunk({}, r.tools?.length ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n';
}

const procs: ChildProcess[] = [];
let ai: Server;
let cookie = '';
let fakeIp = 0;
const ipHdr = () => ({ 'x-forwarded-for': `10.7.${Math.floor(++fakeIp / 250)}.${fakeIp % 250}` });
const admin = (path: string, init: RequestInit = {}) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie, ...(init.headers ?? {}) } });
const j = async (r: Response) => r.json() as Promise<any>;
async function waitFor(fn: () => Promise<boolean>, ms = 8000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}

before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  ai = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    if (req.url === '/v1/models') { res.end(JSON.stringify({ object: 'list', data: [{ id: 'glm-test', object: 'model' }] })); return; }
    const body = JSON.parse(b || '{}');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // The on/off-topic label of a customer message: always on topic here.
    if (String(body.messages?.[0]?.content ?? '').startsWith('You label one customer message')) { res.end(sse({ text: 'ON' })); return; }
    aiCalls.push(body);
    res.end(sse(script.shift() ?? { text: 'تمام' }));
  }); }).listen(AI);
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok, 15000);
  const r = await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) });
  cookie = r.headers.get('set-cookie')!.split(';')[0];
});
after(() => { procs.forEach((p) => p.kill()); ai.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

/** A published honey page (the mock's honey has the hidden «2 + 1 مجاناً»), switch as given. */
async function page(slug: string, on?: boolean): Promise<{ id: string; slug: string }> {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: `عسل ${slug}`, slug, productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  assert.ok(c.id, JSON.stringify(c));
  if (on !== undefined) assert.equal((await setSwitch(c.id, on)).status, 200);
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  return c;
}
const setSwitch = (id: string, on: unknown) => admin(`/pages/${id}/settings`, { method: 'PATCH', body: JSON.stringify({ showHiddenOffers: on }) });
const form = (over: object = {}) => ({ full_name: 'أحمد علي', phone: `079${String(Math.floor(1e6 + Math.random() * 8e6))}`, alt_phone: '', address: 'شارع المدينة 5', city: 'عمّان', notes: '', offerId: 'of-h2', website: '', ms: 5000, variant: 'a', ...over });
const order = (slug: string, body: object) => fetch(`${BASE}/lp-api/order/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify(body) });
const quote = (slug: string, offerId: string) => fetch(`${BASE}/lp-api/quote/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ offerId, city: 'عمّان' }) });
const html = async (slug: string) => (await fetch(`${BASE}/lp/${slug}`)).text();
const mockOrders = async () => (await j(await fetch(`${MOCK}/__mock/orders`))).orders as any[];
const productCalls = async () => ((await j(await fetch(`${MOCK}/__mock/calls`))).calls as { path: string; query: string }[]).filter((c) => c.path === '/products/prod-honey');

test('mock OMS: without include_hidden the products door is unchanged; with it the hidden offer is listed and every offer is marked', async () => {
  const h = { authorization: `Bearer ${'k'.repeat(32)}` };
  const plain = await j(await fetch(`${MOCK}/api/v1/landing/products/prod-honey`, { headers: h }));
  assert.deepEqual(plain.offers.map((o: any) => o.id), ['of-h1', 'of-h2', 'of-h3']);
  assert.ok(plain.offers.every((o: any) => !('hidden' in o)), 'no new key without the flag');
  const all = await j(await fetch(`${MOCK}/api/v1/landing/products/prod-honey?include_hidden=1`, { headers: h }));
  assert.deepEqual(all.offers.map((o: any) => [o.id, o.hidden]), [['of-h1', false], ['of-h2', false], ['of-h3', false], [HIDDEN, true]]);
  assert.deepEqual([all.offers.at(-1).quantity, all.offers.at(-1).freeQuantity], [3, 0], 'a gift is wording: three pieces in quantity');
  const list = await j(await fetch(`${MOCK}/api/v1/landing/products?include_hidden=1`, { headers: h }));
  assert.ok(list.products.find((p: any) => p.id === 'prod-honey').offers.some((o: any) => o.id === HIDDEN));
  assert.ok(!(await j(await fetch(`${MOCK}/api/v1/landing/products`, { headers: h }))).products.find((p: any) => p.id === 'prod-honey').offers.some((o: any) => o.id === HIDDEN));
});

test('a page saved before (and every new page) reads the switch as off; only a boolean is taken', async () => {
  const p = await page('hidden-default');
  const d = await j(await admin(`/pages/${p.id}`));
  assert.equal(d.showHiddenOffers, false);
  assert.equal((await j(await admin('/pages'))).pages.find((x: any) => x.id === p.id).showHiddenOffers, false);
  assert.equal((await setSwitch(p.id, 'yes')).status, 400);
  assert.equal((await j(await admin(`/pages/${p.id}`))).showHiddenOffers, false);
  const h = await html(p.slug);
  assert.ok(!h.includes(HIDDEN) && !h.includes(HIDDEN_NAME) && !h.includes(BADGE), 'a page as it was: no hidden offer, no badge');
  assert.ok(h.includes('of-h1') && h.includes('of-h2') && h.includes('of-h3'), 'its usual offers');
});

test('switch OFF: the hidden offer appears nowhere and its id is refused by quote, order, upsell and the page chat; include_hidden is never sent', async () => {
  const p = await page('hidden-off', false);
  const calls0 = (await productCalls()).length;
  // The page, and the editor's preview.
  const h = await html(p.slug);
  assert.ok(!h.includes(HIDDEN) && !h.includes(HIDDEN_NAME), 'not on the page nor in its script');
  const frame = await (await admin(`/pages/${p.id}/frame`)).text();
  assert.ok(!frame.includes(HIDDEN), 'not in the editor preview');
  // Quote and order: refused here, nothing reaches the OMS.
  const q = await quote(p.slug, HIDDEN);
  assert.equal(q.status, 400);
  assert.equal((await j(q)).fieldErrors.offerId, 'يرجى اختيار أحد العروض.');
  assert.equal((await quote(p.slug, 'of-h2')).status, 200, 'a normal offer is priced as before');
  const before = (await mockOrders()).length;
  const o = await order(p.slug, form({ offerId: HIDDEN }));
  assert.equal(o.status, 400);
  assert.equal((await j(o)).fieldErrors.offerId, 'يرجى اختيار أحد العروض.');
  assert.equal((await mockOrders()).length, before, 'no order was written');
  // Upsell: a normal order, then the hidden id instead of the offer the OMS proposed.
  const ok = await j(await order(p.slug, form({ offerId: 'of-h1' })));
  assert.ok(ok.orderNumber, JSON.stringify(ok));
  assert.equal(ok.postOrderOffer.id, 'of-h2', 'the OMS never proposes the hidden offer');
  const up = await fetch(`${BASE}/lp-api/upsell/${p.slug}/${ok.orderNumber}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ token: ok.addonToken, offerId: HIDDEN }) });
  assert.equal(up.status, 404);
  const calls = (await j(await fetch(`${MOCK}/__mock/calls`))).calls as { path: string }[];
  assert.ok(!calls.some((c) => c.path === `/orders/${ok.orderNumber}/post-order-offer`), 'the hidden id never reached the OMS');
  // The page's assistant («عندك سؤال؟»): a hidden id from the page falls back to the default offer, and the model never sees it.
  const chat = await j(await fetch(`${BASE}/lp-api/store-chat/${p.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ offerId: HIDDEN, variant: 'a' }) }));
  assert.ok(chat.id, JSON.stringify(chat));
  const v = await j(await fetch(`${BASE}/lp-api/chat/${chat.id}`, { headers: { 'x-chat-token': chat.token, ...ipHdr() } }));
  assert.equal(v.order.items[0].offerName, 'عبوتان');
  const tool = await say(chat, 'شو العروض؟', { tools: [{ name: 'get_product_information', input: {} }] }, { tools: [{ name: 'calculate_order_total', input: { offer_id: HIDDEN, city: 'عمّان' } }] }, { text: 'تمام' });
  assert.deepEqual(tool[0].offers.map((o: any) => o.id), ['of-h1', 'of-h2', 'of-h3'], 'get_product_information lists the page\'s offers only');
  assert.match(tool[1].error, /Unknown offer id/, 'calculate_order_total refuses the hidden id');
  // Never asked with include_hidden for this page.
  assert.ok((await productCalls()).slice(calls0).every((c) => !c.query.includes('include_hidden')));
});

test('switch ON: the hidden offer is listed with a «عرض خاص» badge; quote, order and the page chat take its id', async () => {
  const p = await page('hidden-on', true);
  assert.equal((await j(await admin(`/pages/${p.id}`))).showHiddenOffers, true);
  const h = await html(p.slug);
  assert.ok(h.includes(`value="${HIDDEN}"`) || h.includes(`data-offer="${HIDDEN}"`), 'the hidden offer is one of the choices');
  assert.ok(h.includes(HIDDEN_NAME) && h.includes(BADGE), 'with its name and the badge');
  assert.ok((await (await admin(`/pages/${p.id}/frame`)).text()).includes(HIDDEN), 'and in the editor preview');
  assert.ok((await productCalls()).some((c) => c.query === '?include_hidden=1'), 'asked with include_hidden=1');
  const q = await quote(p.slug, HIDDEN);
  assert.equal(q.status, 200);
  assert.equal((await j(q)).net, 22);
  const o = await j(await order(p.slug, form({ offerId: HIDDEN })));
  assert.ok(o.orderNumber, JSON.stringify(o));
  const m = (await mockOrders()).find((x) => x.orderNumber === o.orderNumber);
  assert.equal(m.payload.offerId, HIDDEN);
  assert.equal(m.total, 22);
  // The page's assistant may use it too.
  const chat = await j(await fetch(`${BASE}/lp-api/store-chat/${p.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ offerId: HIDDEN, variant: 'a' }) }));
  const v = await j(await fetch(`${BASE}/lp-api/chat/${chat.id}`, { headers: { 'x-chat-token': chat.token, ...ipHdr() } }));
  assert.equal(v.order.items[0].offerName, HIDDEN_NAME);
  const tool = await say(chat, 'شو العروض؟', { tools: [{ name: 'get_product_information', input: {} }] }, { tools: [{ name: 'calculate_order_total', input: { offer_id: HIDDEN, city: 'عمّان' } }] }, { text: 'تمام' });
  assert.ok(tool[0].offers.some((o: any) => o.id === HIDDEN));
  assert.equal(tool[1].net, 22, 'priced by the OMS');
});

test('cache: one page\'s hidden offers never reach another page of the same product; turning the switch off hides it again at once', async () => {
  const on = await page('hidden-cache-on', true);
  const off = await page('hidden-cache-off', false);
  // ON first (its snapshot with hidden offers is cached), then OFF straight after: OFF reads its own snapshot.
  assert.ok((await html(on.slug)).includes(HIDDEN));
  assert.ok(!(await html(off.slug)).includes(HIDDEN));
  assert.equal((await quote(off.slug, HIDDEN)).status, 400);
  assert.equal((await quote(on.slug, HIDDEN)).status, 200);
  assert.ok((await html(on.slug)).includes(HIDDEN), 'and the other way round');
  // The owner turns it off: the page's cached HTML is dropped and its id refused.
  assert.equal((await setSwitch(on.id, false)).status, 200);
  assert.ok(!(await html(on.slug)).includes(HIDDEN));
  assert.equal((await quote(on.slug, HIDDEN)).status, 400);
  const o = await order(on.slug, form({ offerId: HIDDEN }));
  assert.equal(o.status, 400);
});

/** One customer message; returns the parsed tool results the model was handed back, in order. */
async function say(ch: { id: string; token: string }, text: string, ...replies: Reply[]): Promise<any[]> {
  script.length = 0;
  script.push(...replies);
  const from = aiCalls.length;
  const r = await fetch(`${BASE}/lp-api/chat/${ch.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-token': ch.token, ...ipHdr() }, body: JSON.stringify({ text, cid: randomUUID() }) });
  await r.text();
  const last = aiCalls.at(-1);
  assert.ok(aiCalls.length > from && last, 'the model was asked');
  return (last.messages as any[]).filter((m) => m.role === 'tool').slice(-replies.filter((x) => x.tools).length).map((m) => JSON.parse(m.content));
}
