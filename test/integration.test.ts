// End to end against a real server process and the mock OMS.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { attrCookie, captureAttribution, contractView, readAttrCookie } from '../src/shared/attribution.ts';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4901, OMS = 4902, GRAPH = 4903;
const TG_TOKEN = '123456789:AAHfakeTokenForTheTestsOnly_0123456789';
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`;
const WEBHOOK_SECRET = randomBytes(24).toString('hex');
const dir = mkdtempSync(join(tmpdir(), 'zp-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: 'k'.repeat(32), OMS_API_SECRET: 's'.repeat(32), OMS_WEBHOOK_SECRET: WEBHOOK_SECRET, MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', META_GRAPH_BASE: `http://localhost:${GRAPH}`, TIKTOK_EVENTS_BASE: `http://localhost:${GRAPH}/tt`, SNAP_EVENTS_BASE: `http://localhost:${GRAPH}/snap`, GOOGLE_COLLECT_BASE: `http://localhost:${GRAPH}/ga`, ZP_LEAD_QUIET_MS: '0', ZP_JOB_MS: '300', TRUST_PROXY: 'true', TELEGRAM_API_BASE: `http://localhost:${GRAPH}/tg`,
  AI_API_KEY: 'zk-test-key-never-leaves-the-server', AI_BASE_URL: `http://localhost:${GRAPH}/ai/v1`, AI_MODEL: '', ATTRIBUTION_COOKIE_DAYS: '5',
  ZP_CHAT_PULL_MS: '300', ZP_CHAT_NO_DOOR_MS: '1500',
};

// A small OpenAI-compatible model: answers each request with the next scripted reply, streamed the way
// such servers stream, with a <think> block split across chunks the way some reasoning models send it.
type Reply = { text?: string; tools?: { name: string; input: object }[] };
const claudeScript: Reply[] = [];
const claudeCalls: any[] = [];
const DB_AI_KEY = 'zk-db-key-saved-from-the-settings-screen';
const topicScript: string[] = [];
const topicCalls: any[] = [];
function claudeSse(r: Reply): string {
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: `c${claudeCalls.length}`, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  let out = chunk({ role: 'assistant', content: '' }) + chunk({ content: '<thi' }) + chunk({ content: 'nk>أفكر بالطلب</thi' }) + chunk({ content: 'nk>' });
  if (r.text) {
    const half = Math.ceil(r.text.length / 2);
    out += chunk({ content: r.text.slice(0, half) }) + chunk({ content: r.text.slice(half) });
  }
  (r.tools ?? []).forEach((t, i) => {
    const args = JSON.stringify(t.input), cut = Math.ceil(args.length / 2);
    out += chunk({ tool_calls: [{ index: i, id: `call_${claudeCalls.length}_${i}`, type: 'function', function: { name: t.name, arguments: args.slice(0, cut) } }] });
    out += chunk({ tool_calls: [{ index: i, function: { arguments: args.slice(cut) } }] });
  });
  return out + chunk({}, r.tools?.length ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n';
}
const procs: ChildProcess[] = [];
let graph: Server;
const graphCalls: { url: string; body: any }[] = [];
/** Answers the fake Graph gives instead of its default, first match wins; a `once` answer is used up. */
const graphReplies: { match: (url: string, body: any) => boolean; status: number; body: object; once?: boolean }[] = [];
let traceN = 0;
let cookie = '';
let fakeIp = 0;
const ipHdr = () => ({ 'x-forwarded-for': `10.1.${Math.floor(++fakeIp / 250)}.${fakeIp % 250}` });

const admin = (path: string, init: RequestInit = {}) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie, ...(init.headers ?? {}) } });
const j = async (r: Response) => r.json() as Promise<any>;
/** A session cookie for another user of the workspace (made by the roles test). */
const loginAs = async (email: string) => (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, body: JSON.stringify({ email, password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];

async function waitFor(fn: () => Promise<boolean>, ms = 8000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}

before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  graph = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    if (req.url!.startsWith('/ai/')) {
      const key = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
      // The environment's key, or the one the owner saves in «الإعدادات». A refusal quotes the key back, as some servers do.
      if (key !== 'zk-test-key-never-leaves-the-server' && key !== DB_AI_KEY) { res.writeHead(401); res.end(JSON.stringify({ error: `Incorrect API key provided: ${key}` })); return; }
      if (req.url === '/ai/v1/models') { res.end(JSON.stringify({ object: 'list', data: [{ id: 'glm-test', object: 'model' }] })); return; }
      const body = JSON.parse(b || '{}');
      // The small request that labels a customer message ON or OFF topic: its own queue, ON unless a test says otherwise.
      if (String(body.messages?.[0]?.content ?? '').startsWith('You label one customer message')) {
        topicCalls.push({ ...body, _key: key });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(claudeSse({ text: topicScript.shift() ?? 'ON' }));
        return;
      }
      claudeCalls.push({ ...body, _key: key });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(claudeSse(claudeScript.shift() ?? { text: 'تمام' }));
      return;
    }
    graphCalls.push({ url: req.url!, body: JSON.parse(b || '{}') });
    // A small Telegram: one bot, one forum group with a topic someone wrote in.
    const tg = /^\/tg\/bot([^/]+)\/(\w+)$/.exec(req.url!);
    if (tg) {
      if (tg[1] !== TG_TOKEN) { res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' })); return; }
      const body = JSON.parse(b || '{}');
      if (tg[2] === 'getChat' && String(body.chat_id) !== '-1009876543210') { res.end(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: chat not found' })); return; }
      const result = tg[2] === 'getMe' ? { username: 'zaki_orders_bot' }
        : tg[2] === 'getChat' ? { id: -1009876543210, title: 'طلبات المتجر', type: 'supergroup', is_forum: true }
        : tg[2] === 'getChatMember' ? { status: 'administrator' }
        : tg[2] === 'getUpdates' ? [{ update_id: 1, message: { chat: { id: -1009876543210, title: 'طلبات المتجر', type: 'supergroup', is_forum: true }, message_thread_id: 7, is_topic_message: true, reply_to_message: { forum_topic_created: { name: 'طلبات جديدة' } }, text: 'hi' } }]
        : true;
      res.end(JSON.stringify({ ok: true, result }));
      return;
    }
    const body = JSON.parse(b || '{}');
    const i = graphReplies.findIndex((r) => r.match(req.url!, body));
    if (i >= 0) { const r = graphReplies[i]; if (r.once) graphReplies.splice(i, 1); res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.body)); return; }
    res.end(JSON.stringify({ events_received: 1, messages: [], fbtrace_id: `FT${++traceN}` }));
  }); }).listen(GRAPH);
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok, 15000);
  const r = await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) });
  cookie = r.headers.get('set-cookie')!.split(';')[0];
});
after(() => { procs.forEach((p) => p.kill()); graph.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

const form = (over: object = {}) => ({ full_name: 'أحمد علي', phone: `079${String(Math.floor(1e6 + Math.random() * 8e6))}`, alt_phone: '', address: 'شارع المدينة 5', city: 'عمّان', notes: '', offerId: 'of-h2', website: '', ms: 5000, variant: 'a', attr: { utm_source: 'facebook', fbclid: 'abc' }, ...over });
const post = (slug: string, body: object, key: string = randomUUID()) => fetch(`${BASE}/lp-api/order/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key, 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify(body) });
const mockOrders = async () => (await j(await fetch(`${MOCK}/__mock/orders`))).orders as any[];

let pageId = '', slug = '', rev = 0;

test('login rejects a wrong password and admin needs a session', async () => {
  const r = await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ email: 'o@x.co', password: 'wrong' }) });
  assert.equal(r.status, 401);
  assert.equal((await fetch(`${BASE}/admin-api/pages`)).status, 401);
});

test('create from a structure; publishing makes it public; a draft edit does not leak', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل', slug: 'honey-offer', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  pageId = c.id; slug = c.slug;
  assert.equal((await fetch(`${BASE}/lp/${slug}`)).status, 404);
  const pub = await j(await admin(`/pages/${pageId}/publish`, { method: 'POST' }));
  rev = pub.rev;
  const page = await fetch(`${BASE}/lp/${slug}`);
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy')!;
  assert.ok(!/script-src[^;]*unsafe/.test(csp), csp);
  const html = await page.text();
  assert.match(html, /22 د\.أ/);
  // The OMS regions are taps, not a select; the order below posts one of them (the island reads the checked radio).
  assert.match(html, /<fieldset class="fld cg" data-f="city">/);
  assert.match(html, /<input type="radio" name="city" value="عمّان" required/);
  assert.ok(!html.includes('<select id="f-city"'));

  const content = pub.content; content.seo.title = 'عنوان مسودة لا يظهر';
  const save = await j(await admin(`/pages/${pageId}/draft`, { method: 'PUT', body: JSON.stringify({ content, baseRev: rev }) }));
  rev = save.rev;
  assert.ok(!(await (await fetch(`${BASE}/lp/${slug}`)).text()).includes('عنوان مسودة'));
});

test('two windows: a stale save is refused, not merged', async () => {
  const d = await j(await admin(`/pages/${pageId}`));
  const r = await admin(`/pages/${pageId}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: rev - 1 }) });
  assert.equal(r.status, 409);
  assert.equal((await j(r)).code, 'CONFLICT');
});

test('a page without a product cannot be published', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'بلا منتج', structure: 'quiz', design: 'luxe-gold' }) }));
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 400);
  await admin(`/pages/${c.id}`, { method: 'DELETE' });
});

test('quote: visitor sees delivery before submitting, and it matches the order total', async () => {
  const q = await (await fetch(`${BASE}/lp-api/quote/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ offerId: 'of-h1', city: 'عمّان' }) })).json() as any;
  assert.equal(q.deliveryFee, 2.5); assert.equal(q.cod, 17.5);
  const inc = await (await fetch(`${BASE}/lp-api/quote/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ offerId: 'of-h2', city: 'عمّان' }) })).json() as any;
  assert.equal(inc.deliveryFee, 0); assert.equal(inc.cod, 22);
  const o = await j(await post(slug, form({ offerId: 'of-h1' })));
  assert.equal(o.cod, q.cod);
  assert.equal(o.total, 15); // the stored goods; the fee is written when the OMS ships it
});

test('every product in the OMS reaches the page builder, including ones that cannot sell yet', async () => {
  const { products } = await j(await admin('/products'));
  assert.deepEqual(products.map((p: any) => p.id).sort(), ['prod-archived', 'prod-honey', 'prod-lamp', 'prod-shirt']);
  assert.equal(products.find((p: any) => p.id === 'prod-archived').status, 'ARCHIVED');
  assert.ok(products.every((p: any) => p.storeName));
});

// ── sizes and colours (contract additive §1/§3/§4/§5): the mock's prod-shirt ──
let shirt = '';
const shirtForm = (over: object = {}) => form({ offerId: 'of-s1', ...over });
const shirtQuote = (body: object) => fetch(`${BASE}/lp-api/quote/${shirt}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify(body) });

test('variants: the page shows one picker per piece; a product without variants shows none', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'قميص', slug: 'shirt-offer', productId: 'prod-shirt', structure: 'offer-first', design: 'cod-clean' }) }));
  shirt = c.slug;
  await admin(`/pages/${c.id}/publish`, { method: 'POST' });
  const html = await (await fetch(`${BASE}/lp/${shirt}`)).text();
  assert.match(html, /<div class="un" id="lp-units" data-f="units">/);
  assert.match(html, /<legend>اختر المقاس واللون<\/legend>/, 'the default offer is one piece');
  assert.match(html, /<input type="radio" name="u0-0" value="sz-xl"/);
  assert.match(html, /aria-label="كحلي"/);
  assert.match(html, /"vq":\{"of-s1":1,"of-s2":2,"of-s3":3,"of-s3-old":3\}/);
  const honey = await (await fetch(`${BASE}/lp/${slug}`)).text();
  assert.ok(!honey.includes('lp-units') && !honey.includes('"vr"'));
});

test('variants: the quote prices every piece; a sold-out choice is refused on its piece', async () => {
  const base = await j(await shirtQuote({ offerId: 'of-s2', city: 'عمّان' }));
  assert.equal(base.subtotal, 22); assert.equal(base.unitsRequired, 2);
  const q = await j(await shirtQuote({ offerId: 'of-s2', city: 'عمّان', units: ['v-xl-black', 'v-s-navy'] }));
  assert.equal(q.variantsDelta, 2); assert.equal(q.subtotal, 24); assert.equal(q.cod, 26.5);
  const out = await shirtQuote({ offerId: 'of-s2', city: 'عمّان', units: ['v-s-black', 'v-m-white'] });
  assert.equal(out.status, 400);
  assert.equal((await j(out)).fieldErrors['units.1'], 'نفد «M · أبيض». اختر خيارًا آخر.');
  assert.equal((await shirtQuote({ offerId: 'of-s2', city: 'عمّان', units: ['a,b'] })).status, 400);
});

test('variants: the order route refuses missing or miscounted pieces itself, and forwards the OMS refusal as it is', async () => {
  const before = (await mockOrders()).length;
  const none = await post(shirt, shirtForm());
  assert.equal(none.status, 400);
  assert.deepEqual((await j(none)).fieldErrors, { units: 'يرجى اختيار المقاس واللون لكل قطعة.' });
  assert.equal((await post(shirt, shirtForm({ offerId: 'of-s3', units: ['v-s-black', 'v-s-black'] }))).status, 400);
  assert.equal((await mockOrders()).length, before, 'nothing reached the OMS');
  const gone = await post(shirt, shirtForm({ units: ['v-xl-navy'] }));
  assert.equal(gone.status, 400);
  assert.equal((await j(gone)).fieldErrors['units.0'], 'أحد الخيارات المختارة لم يعد متاحًا. أعد تحميل الصفحة.');
  const few = await post(shirt, shirtForm({ offerId: 'of-s3', units: ['v-l-black', 'v-l-black', 'v-l-black', 'v-l-black'].slice(0, 3) }));
  assert.equal(few.status, 200, 'three of the three left');
  const more = await post(shirt, shirtForm({ units: ['v-l-black'] }));
  assert.equal((await j(more)).fieldErrors['units.0'], 'نفد «L · أسود». اختر خيارًا آخر.');
  // «قطعتان + الثالثة هدية» is three pieces (quantity 3, freeQuantity 0): a choice for each, the third too; one of them XL (+2).
  assert.equal((await post(shirt, shirtForm({ offerId: 'of-s3', units: ['v-s-black', 'v-xl-black'] }))).status, 400, 'two choices are not enough for three pieces');
  const ok = await j(await post(shirt, shirtForm({ offerId: 'of-s3', units: ['v-s-black', 'v-xl-black', 'v-m-navy'] })));
  assert.equal(ok.total, 32);
  const sent = (await mockOrders()).find((o) => o.orderNumber === ok.orderNumber);
  assert.deepEqual(sent.payload.units, [{ variantId: 'v-s-black' }, { variantId: 'v-xl-black' }, { variantId: 'v-m-navy' }]);
  // The same deal from an older OMS (quantity 2 + freeQuantity 1) still needs, and sends, three.
  assert.equal((await post(shirt, shirtForm({ offerId: 'of-s3-old', units: ['v-s-black', 'v-xl-black'] }))).status, 400);
  const old = await j(await post(shirt, shirtForm({ offerId: 'of-s3-old', units: ['v-s-black', 'v-xl-black', 'v-m-navy'] })));
  assert.equal(old.total, 32);
  assert.equal((await mockOrders()).find((o) => o.orderNumber === old.orderNumber).payload.units.length, 3);
  // A product without variants never sends units, whatever the browser posts.
  const honey = await j(await post(slug, form({ units: ['x'] })));
  assert.ok(!('units' in (await mockOrders()).find((o) => o.orderNumber === honey.orderNumber).payload));
  await fetch(`${MOCK}/__mock/variant`, { method: 'POST', body: JSON.stringify({ productId: 'prod-shirt', reset: true }) });
});

test('variants: a form set to hide the choice shows none, and its order goes without one for the team to ask', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'قميص بلا ألوان', slug: 'shirt-ask-on-call', productId: 'prod-shirt', structure: 'offer-first', design: 'cod-clean' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  const content = d.content;
  content.sections.find((s: any) => s.type === 'form').variantPicker = 'hidden';
  assert.equal((await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content, baseRev: d.page?.rev ?? d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  const html = await (await fetch(`${BASE}/lp/${c.slug}`)).text();
  assert.ok(!html.includes('lp-units') && !html.includes('"vr"'), 'no picker, and the page script has no sizes to ask for');
  const r = await post(c.slug, shirtForm());
  assert.equal(r.status, 200, await r.clone().text());
  const num = (await j(r)).orderNumber;
  const sent = (await mockOrders()).find((o) => o.orderNumber === num);
  assert.ok(!('units' in sent.payload), 'the order goes without a choice: the OMS marks it for the call');
  // Whatever the browser posts, a hidden choice sends none.
  const forced = await j(await post(c.slug, shirtForm({ units: ['v-s-black'] })));
  assert.ok(!('units' in (await mockOrders()).find((o) => o.orderNumber === forced.orderNumber).payload));
});

test('variants: the one-time offer after the order needs a choice for each of its pieces', async () => {
  const o = await j(await post(shirt, shirtForm({ units: ['v-s-navy'] })));
  assert.equal(o.postOrderOffer.id, 'of-s2');
  const press = (body: object) => fetch(`${BASE}/lp-api/upsell/${shirt}/${o.orderNumber}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ token: o.addonToken, offerId: 'of-s2', ...body }) });
  const bare = await press({});
  assert.equal(bare.status, 400); assert.ok((await j(bare)).fieldErrors.units);
  const r = await press({ units: ['v-s-navy', 'v-xl-white'] });
  assert.equal(r.status, 200);
  assert.equal((await j(r)).total, 24);
  assert.deepEqual((await mockOrders()).find((x) => x.orderNumber === o.orderNumber).units, ['v-s-navy', 'v-xl-white']);
});

test('a wrong OMS key is a fault between systems: the order waits, the customer is not refused', async () => {
  const count = (await mockOrders()).length;
  await fetch(`${MOCK}/__mock/bad-key`, { method: 'POST', body: JSON.stringify({ bad: true }) });
  const r = await post(slug, form({ offerId: 'of-h2' }));
  assert.equal(r.status, 202);
  assert.equal((await j(r)).queued, true);
  await fetch(`${MOCK}/__mock/bad-key`, { method: 'POST', body: JSON.stringify({ bad: false }) });
  await waitFor(async () => (await mockOrders()).length === count + 1);
});

test('the browser cannot set the price', async () => {
  const r = await j(await post(slug, form({ price: 1, total: 1, offerId: 'of-h2' })));
  assert.equal(r.total, 22);
  const sent = (await mockOrders()).find((o) => o.orderNumber === r.orderNumber);
  assert.ok(!('price' in sent.payload)); assert.ok(!('total' in sent.payload));
});

test('double submit with one key: one order, same number', async () => {
  const key = randomUUID(), body = form();
  const before = (await mockOrders()).length;
  const [a, b] = await Promise.all([post(slug, body, key), post(slug, body, key)]);
  const statuses = [a.status, b.status].sort();
  assert.ok(statuses[0] === 200, String(statuses));
  await new Promise((r) => setTimeout(r, 200));
  const again = await j(await post(slug, body, key));
  assert.equal((await mockOrders()).length, before + 1);
  assert.equal(again.orderNumber, (await mockOrders()).at(-1).orderNumber);
});

test('validation: honeypot, too-fast bot, wrong-country phone, unknown city, cross-origin', async () => {
  assert.equal((await post(slug, form({ website: 'x' }))).status, 400);
  assert.equal((await post(slug, form({ ms: 100 }))).status, 400);
  const bad = await post(slug, form({ phone: '0932545678' }));
  assert.equal(bad.status, 400); assert.match((await j(bad)).fieldErrors.phone, /أردني/);
  const city = await post(slug, form({ city: 'باريس' }));
  assert.equal(city.status, 400); assert.ok((await j(city)).fieldErrors.city);
  const x = await fetch(`${BASE}/lp-api/order/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), origin: 'https://evil.example', ...ipHdr() }, body: JSON.stringify(form()) });
  assert.equal(x.status, 403);
});

test('blocked number gets the neutral refusal', async () => {
  const r = await post(slug, form({ phone: '0790000000' }));
  assert.equal(r.status, 400);
  const b = await j(r);
  assert.equal(b.error, 'تعذر إرسال الطلب، يرجى التواصل معنا');
  assert.equal(b.fieldErrors, undefined);
});

test('rate limit lives in the shared store and answers Arabic with Retry-After', async () => {
  const ip = { 'x-forwarded-for': '10.200.200.200' };
  let last: Response | undefined;
  for (let i = 0; i < 11; i++) last = await fetch(`${BASE}/lp-api/order/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), ...ip }, body: '{}' });
  assert.equal(last!.status, 429);
  assert.ok(last!.headers.get('retry-after'));
  assert.match((await j(last!)).error, /محاولات كثيرة/);
});

test('OMS down: order is accepted, queued, then delivered once with the same key', async () => {
  const count = (await mockOrders()).length;
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: true }) });
  const r = await post(slug, form());
  assert.equal(r.status, 202);
  const b = await j(r);
  assert.equal(b.queued, true);
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: false }) });
  await waitFor(async () => (await mockOrders()).length === count + 1);
});

test('post-order offer replaces the offer on the same order, once; figures come from the OMS', async () => {
  const o = await j(await post(slug, form({ offerId: 'of-h1' })));
  assert.equal(o.postOrderOffer.id, 'of-h2');
  const count = (await mockOrders()).length;
  const press = () => fetch(`${BASE}/lp-api/upsell/${slug}/${o.orderNumber}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ token: o.addonToken, offerId: o.postOrderOffer.id }) });
  const r = await j(await press());
  assert.equal(r.total, 22); assert.equal(r.added, 7); assert.equal(r.cod, 22); assert.equal(r.offer.name, 'عبوتان');
  const row = (await mockOrders()).find((x) => x.orderNumber === o.orderNumber);
  assert.equal(row.total, 22); assert.equal(row.payload.offerId, 'of-h2'); assert.deepEqual(row.addOns, []);
  assert.equal((await mockOrders()).length, count);
  assert.equal((await press()).status, 409);
});

test('an order already on the largest offer is offered nothing', async () => {
  assert.equal((await j(await post(slug, form({ offerId: 'of-h3' })))).postOrderOffer, null);
});

test('CAPI: hashed phone with order country code, deduped id, token out of the URL', async () => {
  const px = await j(await admin('/pixels', { method: 'POST', body: JSON.stringify({ platform: 'META', pixelId: '123456789012345', name: 'm' }) }));
  await admin(`/pixels/${px.id}`, { method: 'PATCH', body: JSON.stringify({ capiToken: 'EAAB-secret-token' }) });
  const listed = await j(await admin('/pixels'));
  assert.ok(!JSON.stringify(listed).includes('EAAB-secret-token'));
  const phone = '0790123499';
  const o = await j(await post(slug, form({ phone, attr: { utm_source: 'fb', fbp: 'fb.1.1.1' } })));
  await waitFor(async () => graphCalls.some((c) => c.body.data?.[0].event_id === o.eventId));
  const call = graphCalls.find((c) => c.body.data?.[0].event_id === o.eventId)!;
  assert.ok(!call.url.includes('token'));
  assert.equal(call.body.access_token, 'EAAB-secret-token');
  assert.deepEqual(call.body.data[0].user_data.ph, [createHash('sha256').update('962790123499').digest('hex')]);
  assert.equal(call.body.data[0].custom_data.value, 22);
  assert.equal(call.body.data[0].user_data.fbp, 'fb.1.1.1');
  const html = await (await fetch(`${BASE}/lp/${slug}`, { headers: { 'cache-control': 'no-cache' } })).text();
  assert.ok(html.includes('123456789012345'));
  assert.ok(!html.includes('EAAB'));
});

function signed(body: string, ts = String(Date.now()), delivery = randomUUID()) {
  return { 'content-type': 'application/json', 'x-zaki-timestamp': ts, 'x-zaki-delivery': delivery, 'x-zaki-signature': `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(`${ts}.${body}`).digest('hex')}` };
}

test('webhook: bad signature and stale timestamp refused; replay counted once', async () => {
  const o = await j(await post(slug, form()));
  const body = JSON.stringify({ event: 'order.delivered', at: new Date().toISOString(), data: { orderNumber: o.orderNumber, total: 22, currency: 'JOD' } });
  assert.equal((await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: { ...signed(body), 'x-zaki-signature': 'sha256=00' }, body })).status, 401);
  assert.equal((await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: signed(body, String(Date.now() - 3600_000)), body })).status, 401);
  const h = signed(body);
  assert.equal((await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: h, body })).status, 200);
  assert.equal((await j(await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: h, body }))).duplicate, true);
  const a = await j(await admin('/analytics?days=1'));
  assert.equal(a.series.at(-1).delivered, 1);
});

test('archived product: page goes away and the order door refuses', async () => {
  await fetch(`${MOCK}/__mock/product`, { method: 'POST', body: JSON.stringify({ id: 'prod-lamp', status: 'ARCHIVED' }) });
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'مصباح', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  await admin(`/pages/${c.id}/settings`, { method: 'PATCH', body: JSON.stringify({ productId: 'prod-honey' }) });
  await admin(`/pages/${c.id}/publish`, { method: 'POST' });
  await fetch(`${MOCK}/__mock/product`, { method: 'POST', body: JSON.stringify({ id: 'prod-honey', storeActive: false }) });
  const ts = String(Date.now());
  const body = JSON.stringify({ event: 'product.changed', at: new Date().toISOString(), data: { productId: 'prod-honey' } });
  await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: signed(body, ts), body });
  assert.equal((await fetch(`${BASE}/lp/${c.slug}`)).status, 410);
  assert.equal((await post(c.slug, form())).status, 409);
  await fetch(`${MOCK}/__mock/product`, { method: 'POST', body: JSON.stringify({ id: 'prod-honey', storeActive: true }) });
  const body2 = JSON.stringify({ event: 'product.changed', at: new Date().toISOString(), data: { productId: 'prod-honey' } });
  await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: signed(body2), body: body2 });
});

test('renamed slug redirects permanently and keeps the campaign query', async () => {
  await admin(`/pages/${pageId}/settings`, { method: 'PATCH', body: JSON.stringify({ slug: 'honey-new' }) });
  const r = await fetch(`${BASE}/lp/honey-offer?c=SUMMER1&utm_source=fb`, { redirect: 'manual' });
  assert.equal(r.status, 308);
  assert.equal(r.headers.get('location'), '/lp/honey-new?c=SUMMER1&utm_source=fb');
  slug = 'honey-new';
});

function hostGet(host: string, path = '/'): Promise<number> {
  return new Promise((resolve, reject) => {
    request({ port: PORT, path, headers: { host } }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject).end();
  });
}

test('custom domain is not served, and gets no certificate, before verification', async () => {
  const d = await j(await admin('/domains', { method: 'POST', body: JSON.stringify({ host: 'shop.example.com', pageId }) }));
  assert.equal(d.verified, false);
  assert.match(d.txtValue, /^zaki-verify-/);
  assert.equal(await hostGet('shop.example.com'), 404);
  assert.equal((await fetch(`${BASE}/internal/tls-allow?domain=shop.example.com`)).status, 404);
});

test('history: restore brings an old version into the draft without touching live', async () => {
  const before = await j(await admin(`/pages/${pageId}`));
  before.content.sections[0].text = 'نسخة جديدة';
  rev = (await j(await admin(`/pages/${pageId}/draft`, { method: 'PUT', body: JSON.stringify({ content: before.content, baseRev: before.rev }) }))).rev;
  await admin(`/pages/${pageId}/publish`, { method: 'POST' });
  const { versions } = await j(await admin(`/pages/${pageId}/versions`));
  assert.ok(versions.length >= 2);
  const restored = await j(await admin(`/pages/${pageId}/versions/${versions.at(-1).id}/restore`, { method: 'POST' }));
  assert.notEqual(restored.content.sections[0].text, 'نسخة جديدة');
  const html = await (await fetch(`${BASE}/lp/${slug}`)).text();
  assert.ok(html.includes('نسخة جديدة'));
});

test('A/B: a visitor keeps their variant; ending on B publishes B', async () => {
  await admin(`/pages/${pageId}/experiment`, { method: 'POST' });
  const d = await j(await admin(`/pages/${pageId}`));
  const b = structuredClone(d.experiment.content);
  b.sections[0].text = 'النسخة ب';
  await admin(`/pages/${pageId}/experiment`, { method: 'PUT', body: JSON.stringify({ content: b, split: 95 }) });
  const browser = { 'user-agent': 'Mozilla/5.0 Chrome' };
  let seen: string | null = null, tries = 0, html = '';
  while (!seen && tries++ < 40) {
    const r = await fetch(`${BASE}/lp/${slug}`, { headers: browser });
    html = await r.text();
    const c = r.headers.get('set-cookie')?.split(';')[0];
    if (c?.endsWith('=b')) seen = c;
  }
  assert.ok(seen, 'never assigned to b');
  for (let i = 0; i < 6; i++) assert.ok((await (await fetch(`${BASE}/lp/${slug}`, { headers: { ...browser, cookie: seen! } })).text()).includes('النسخة ب'));
  assert.ok(html.includes('النسخة ب'));
  await admin(`/pages/${pageId}/experiment?winner=b`, { method: 'DELETE' });
  assert.ok((await (await fetch(`${BASE}/lp/${slug}`)).text()).includes('النسخة ب'));
});

test('beacon: bots are not visits, people are', async () => {
  const send = (ua: string) => fetch(`${BASE}/lp-api/e`, { method: 'POST', headers: { 'user-agent': ua, ...ipHdr() }, body: JSON.stringify({ p: pageId, v: 'a', t: 'view', u: 'facebook' }) });
  const views = async () => (await j(await admin('/analytics?days=1'))).series.at(-1).views as number;
  const v0 = await views();
  await send('facebookexternalhit/1.1');
  assert.equal(await views(), v0);
  await send('Mozilla/5.0 (iPhone) Mobile');
  assert.equal(await views(), v0 + 1);
});

test('«فتح الكيبورد»: off by default, on once published; visits and orders carry it, old ones stay unknown', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'كيبورد', slug: 'af-test', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  await admin(`/pages/${c.id}/publish`, { method: 'POST' });
  const cfgOf = (html: string) => JSON.parse(/<script type="application\/json" id="lp-cfg">(.*?)<\/script>/s.exec(html)![1]);
  const off = await (await fetch(`${BASE}/lp/af-test`)).text();
  assert.equal(cfgOf(off).af, 0, 'a page that never set it runs with it off');
  assert.equal(off.match(/id="lp-form-anchor"/g)?.length, 1, 'one anchor, above the quantity chooser');
  // The owner turns it on.
  const d = await j(await admin(`/pages/${c.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, autoFocus: true } : s));
  assert.equal((await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  await admin(`/pages/${c.id}/publish`, { method: 'POST' });
  assert.equal(cfgOf(await (await fetch(`${BASE}/lp/af-test`)).text()).af, 1);

  const beacon = (extra: object) => fetch(`${BASE}/lp-api/e`, { method: 'POST', headers: { 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ p: c.id, v: 'a', t: 'view', u: '', ...extra }) });
  await beacon({ f: 1 }); await beacon({ f: 1 }); await beacon({ f: 0 }); await beacon({}); await beacon({ f: 'yes' });
  const on = await j(await post('af-test', form({ af: 1 })));
  const offOrder = await j(await post('af-test', form({ af: 0 })));
  const old = await j(await post('af-test', form()));
  const junk = await j(await post('af-test', form({ af: 'yes' })));
  for (const o of [on, offOrder, old, junk]) assert.ok(o.orderNumber, JSON.stringify(o));
  // Nothing about it reaches the OMS: the order contract is unchanged.
  const sent = (await mockOrders()).find((o) => o.orderNumber === on.orderNumber);
  assert.ok(sent && !JSON.stringify(sent).includes('"af"') && !/autofocus/i.test(JSON.stringify(sent)));

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'zaki-pages.db'));
  const flag = (n: string) => (db.prepare('SELECT autofocus FROM orders WHERE order_number=?').get(n) as any).autofocus;
  assert.equal(flag(on.orderNumber), 1); assert.equal(flag(offOrder.orderNumber), 0);
  assert.equal(flag(old.orderNumber), null, 'an order without the mark is unknown, never guessed');
  assert.equal(flag(junk.orderNumber), null);
  db.close();

  const a = await j(await admin(`/analytics?days=1&pageId=${c.id}`));
  assert.equal(a.autoFocus.now, true);
  const row = (k: string) => a.autoFocus.rows.find((r: any) => r.key === k);
  assert.deepEqual([row('on').views, row('on').orders], [2, 1]);
  assert.deepEqual([row('off').views, row('off').orders], [1, 1]);
  assert.deepEqual([row('unknown').views, row('unknown').orders], [2, 2]);
  assert.ok(row('on').revenue > 0);
  await admin(`/pages/${c.id}`, { method: 'DELETE' });
});

test('schedule: a future publish fires on its own', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'مجدولة', productId: 'prod-honey', structure: 'origin', design: 'organic-olive' }) }));
  assert.equal((await admin(`/pages/${c.id}/schedule`, { method: 'POST', body: JSON.stringify({ at: Date.now() - 5000 }) })).status, 400);
  const { publishAt } = await j(await admin(`/pages/${c.id}/schedule`, { method: 'POST', body: JSON.stringify({ at: Date.now() + 1500 }) }));
  assert.ok(publishAt);
  assert.equal((await fetch(`${BASE}/lp/${c.slug}`)).status, 404);
  await waitFor(async () => (await fetch(`${BASE}/lp/${c.slug}`)).status === 200);
});

test('a preview link shows the draft but can never take an order or fire a pixel', async () => {
  const { url } = await j(await admin(`/pages/${pageId}/preview-token`, { method: 'POST' }));
  const r = await fetch(url);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.ok(!html.includes('id="lp-form"'));
  assert.ok(!html.includes('lp-cfg'));
  assert.equal((await fetch(`${BASE}/lp/${slug}?p=1.forged`)).status, 200); // falls through to the live page
  assert.ok(!(await (await fetch(`${BASE}/lp/${slug}?p=1.forged`)).text()).includes('class="ph"'));
});

test('media upload checks the bytes, not the name', async () => {
  const send = (bytes: Uint8Array, name: string) => { const f = new FormData(); f.set('file', new File([bytes as BlobPart], name)); return fetch(`${BASE}/admin-api/media`, { method: 'POST', headers: { cookie }, body: f }); };
  assert.equal((await send(new TextEncoder().encode('<svg onload=alert(1)>'), 'a.png')).status, 400);
  assert.equal((await send(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), 'a.png')).status, 400); // right signature, not a picture
  const { default: sharp } = await import('sharp');
  const big = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#c2410c' } }).png({ compressionLevel: 0 }).toBuffer();
  const ok = await send(new Uint8Array(big), 'a.txt');
  assert.equal(ok.status, 200);
  const up = await j(ok);
  assert.match(up.url, /^\/m\/.+\.webp$/);
  assert.equal(up.width, 800);
  assert.ok(up.bytes <= 50 * 1024 && up.bytes < up.originalBytes);
  const m = await sharp(Buffer.from(await (await fetch(BASE + up.url)).arrayBuffer())).metadata();
  assert.equal(m.format, 'webp');
  assert.ok((await j(await admin('/media'))).media.some((x: any) => x.url === up.url));
});

test('OMS product photos are compressed and then served from here', async () => {
  const first = await (await fetch(`${BASE}/lp/${slug}`)).text();
  assert.ok(first.includes('/img/honey') || first.includes('/m/'));
  await waitFor(async () => /\/m\/[\w-]+\.webp/.test(await (await fetch(`${BASE}/lp/${slug}`)).text()));
});

test('an accepted offer is not a second Purchase on any platform', async () => {
  const o = await j(await post(slug, form()));
  await waitFor(async () => graphCalls.some((c) => c.body.data?.[0].event_id === o.eventId));
  await j(await fetch(`${BASE}/lp-api/upsell/${slug}/${o.orderNumber}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ token: o.addonToken, offerId: o.postOrderOffer.id }) }));
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(graphCalls.filter((c) => JSON.stringify(c.body).includes(o.orderNumber)).length, 1);
});

test('server conversions reach TikTok, Snapchat and Google with the browser event id', async () => {
  const make = async (platform: string, pixelId: string) => { const p = await j(await admin('/pixels', { method: 'POST', body: JSON.stringify({ platform, pixelId, name: platform }) })); assert.equal((await admin(`/pixels/${p.id}`, { method: 'PATCH', body: JSON.stringify({ capiToken: `tok-${platform}` }) })).status, 200); };
  await make('TIKTOK', 'C1234567890ABC'); await make('SNAPCHAT', '12345678-1234-1234-1234-123456789012'); await make('GOOGLE', 'G-ABC123');
  const o = await j(await post(slug, form({ phone: '0790123477', attr: { ttclid: 'tt1', ttp: 'ttp1', sccid: 'sc1', scid: 'scid1', ga: 'GA1.1.111.222' } })));
  const of = (part: string) => graphCalls.find((c) => c.url.startsWith(part) && JSON.stringify(c.body).includes(o.orderNumber));
  await waitFor(async () => !!(of('/tt') && of('/snap') && of('/ga')));
  const tt = of('/tt')!.body, sn = of('/snap')!, ga = of('/ga')!;
  assert.equal(tt.data[0].event, 'CompletePayment'); assert.equal(tt.data[0].event_id, o.eventId);
  assert.equal(tt.data[0].user.phone, createHash('sha256').update('+962790123477').digest('hex')); assert.equal(tt.data[0].user.ttclid, 'tt1');
  assert.equal(sn.body.data[0].event_name, 'PURCHASE'); assert.equal(sn.body.data[0].event_id, o.eventId); assert.equal(sn.body.data[0].user_data.sc_click_id, 'sc1');
  assert.match(ga.url, /measurement_id=G-ABC123&api_secret=tok-GOOGLE/);
  assert.equal(ga.body.client_id, '111.222'); assert.equal(ga.body.events[0].name, 'purchase'); assert.equal(ga.body.events[0].params.transaction_id, o.orderNumber);
  assert.equal((await admin('/pixels', { method: 'POST', body: JSON.stringify({ platform: 'GOOGLE', pixelId: 'AW-99', name: 'ads' }) })).status, 200);
  const ads = (await j(await admin('/pixels'))).pixels.find((p: any) => p.pixelId === 'AW-99');
  assert.equal((await admin(`/pixels/${ads.id}`, { method: 'PATCH', body: JSON.stringify({ capiToken: 'x' }) })).status, 400);
});

test('a repeat on the same phone and product is held; a person can release it', async () => {
  const before = (await mockOrders()).length;
  assert.ok((await j(await post(slug, form({ phone: '0790123488' })))).orderNumber);
  const again = await j(await post(slug, form({ phone: '٠٧٩٠١٢٣٤٨٨' })));
  assert.equal(again.held, 'duplicate'); assert.equal(again.orderNumber, undefined); assert.equal(again.eventId, undefined);
  assert.equal((await mockOrders()).length, before + 1);
  const { held, orders } = await j(await admin('/orders'));
  assert.equal(held.length, 1);
  assert.equal(orders[0].attribution.fbclid, 'abc');
  assert.equal((await admin(`/held/${held[0].id}/release`, { method: 'POST' })).status, 200);
  assert.equal((await mockOrders()).length, before + 2);
  assert.equal((await j(await admin('/orders'))).held.length, 0);
});

test('a test number never reaches the OMS or the team', async () => {
  const s = await j(await admin('/settings'));
  await admin('/settings', { method: 'PUT', body: JSON.stringify({ ...s, testPhones: ['0790111222'], duplicateHours: 24 }) });
  const before = (await mockOrders()).length;
  const key = randomUUID();
  const r = await j(await post(slug, form({ phone: '+962790111222' }), key));
  assert.equal(r.held, 'test');
  assert.equal((await j(await post(slug, form({ phone: '+962790111222' }), key))).held, 'test'); // a retry stays one row
  assert.equal((await mockOrders()).length, before);
  const { held } = await j(await admin('/orders'));
  assert.equal(held.filter((h: any) => h.kind === 'test').length, 1);
  assert.equal((await admin(`/held/${held[0].id}/release`, { method: 'POST' })).status, 400);
  await admin('/settings', { method: 'PUT', body: JSON.stringify({ ...s, testPhones: [] }) });
});

test('abandoned: a valid phone is kept encrypted, and disappears when the order arrives', async () => {
  const key = randomUUID();
  const lead = (body: object) => fetch(`${BASE}/lp-api/lead/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Mobile', ...ipHdr() }, body: JSON.stringify(body) });
  await lead({ key: randomUUID(), name: 'x', phone: '123' });
  assert.equal((await j(await admin('/leads'))).leads.length, 0);
  await lead({ key, name: 'سلمى', phone: '0790123466', city: 'عمّان' });
  await new Promise((r) => setTimeout(r, 20));
  const { leads } = await j(await admin('/leads'));
  assert.equal(leads.length, 1); assert.equal(leads[0].name, 'سلمى'); assert.equal(leads[0].phone, '962790123466');
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(join(dir, 'zaki-pages.db'));
  assert.ok(!JSON.stringify(d.prepare('SELECT * FROM leads').all()).includes('790123466'));
  d.close();
  assert.equal((await admin(`/leads/${leads[0].id}`, { method: 'PATCH', body: JSON.stringify({ status: 'contacted' }) })).status, 200);
  await post(slug, form({ phone: '0790123466' }), key);
  assert.equal((await j(await admin('/leads'))).leads.length, 0);
});

test('custom code: live page only, looser policy only there, every save restorable', async () => {
  const strict = (await fetch(`${BASE}/lp/${slug}`)).headers.get('content-security-policy')!;
  assert.ok(!/script-src[^;]*unsafe/.test(strict));
  await admin('/code', { method: 'PUT', body: JSON.stringify({ scope: 'store', head: '<meta name="v1">', foot: '' }) });
  await admin('/code', { method: 'PUT', body: JSON.stringify({ scope: 'store', head: '<meta name="v2">', foot: '' }) });
  await admin('/code', { method: 'PUT', body: JSON.stringify({ scope: pageId, foot: '<i id="only-here"></i>' }) });
  const r = await fetch(`${BASE}/lp/${slug}`), html = await r.text();
  assert.ok(html.includes('v2') && html.includes('only-here'));
  assert.ok(/script-src[^;]*unsafe-inline/.test(r.headers.get('content-security-policy')!));
  const { versions } = await j(await admin('/code?scope=store'));
  assert.equal(versions.length, 2);
  await admin(`/code/versions/${versions[1].id}/restore`, { method: 'POST' });
  assert.ok((await (await fetch(`${BASE}/lp/${slug}`)).text()).includes('name="v1"'));
  await admin('/code', { method: 'PUT', body: JSON.stringify({ scope: 'store', head: '', foot: '' }) });
  await admin('/code', { method: 'PUT', body: JSON.stringify({ scope: pageId, foot: '' }) });
  assert.ok(!/script-src[^;]*unsafe/.test((await fetch(`${BASE}/lp/${slug}`)).headers.get('content-security-policy')!));
});

test('roles: an editor drafts, a publisher publishes, only the owner holds code', async () => {
  const login = async (email: string) => (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ email, password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
  for (const role of ['editor', 'publisher']) assert.equal((await admin('/users', { method: 'POST', body: JSON.stringify({ email: `${role}@x.co`, password: 'password-1234', role }) })).status, 200);
  const as = async (who: string, path: string, method = 'POST') => (await fetch(`${BASE}/admin-api${path}`, { method, headers: { cookie: await login(who), 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' })).status;
  assert.equal(await as('editor@x.co', `/pages/${pageId}/publish`), 403);
  assert.equal(await as('editor@x.co', `/pages/${pageId}/unpublish`), 403);
  assert.equal(await as('publisher@x.co', `/pages/${pageId}/publish`), 200);
  assert.equal(await as('publisher@x.co', '/code?scope=store', 'GET'), 403);
});

test('publishing compresses every picture to a phone and a large copy, and cuts the fonts to the page', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'خفيفة', slug: 'light-page', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  const html = await (await fetch(`${BASE}/lp/light-page`)).text();
  // Every picture a <picture>: AVIF then WebP at its widths (sharp-images.test.ts), the main WebP as the plain <img>, its size stated.
  assert.match(html, /<picture><source type="image\/avif" srcset="\/m\/[\w-]+\.avif \d+w[^"]*" sizes="[^"]+"><source type="image\/webp"[^>]+><img[^>]+src="\/m\/[\w-]+\.webp" srcset="[^"]+"[^>]+width="\d+" height="\d+"/);
  assert.ok(!html.includes('/a/f/'), 'a full font file is still referenced');
  const font = /url\((\/a\/fs\/[\w]+\.woff2)\)/.exec(html)![1];
  const r = await fetch(BASE + font);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control') ?? '', /immutable/);
  assert.ok((await r.arrayBuffer()).byteLength < 12 * 1024);
  const w = await j(await admin(`/pages/${c.id}/weight`));
  assert.ok(w.total > 0 && w.total <= w.budget, JSON.stringify(w));
  assert.ok(w.parts.hero > 0 && w.parts.hero <= 60 * 1024, JSON.stringify(w.parts));
});

test('a clothes page opens on its rail, keeps a strict script policy, and the chosen colour reaches the order', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'هودي', slug: 'hoodie-rail', productId: 'prod-honey', structure: 'fashion', design: 'street-pastel' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  assert.deepEqual(d.content.sections.slice(0, 2).map((s: any) => s.type), ['rail', 'looks']);
  assert.equal(d.content.theme.design, 'street-pastel');
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  const page = await fetch(`${BASE}/lp/hoodie-rail`);
  assert.equal(page.status, 200);
  assert.ok(!/script-src[^;]*unsafe/.test(page.headers.get('content-security-policy')!));
  const html = await page.text();
  assert.equal((html.match(/<li class="rl-i"/g) ?? []).length, 3);
  assert.match(html, /<span class="rl-tag">22 د\.أ<\/span>/);
  // A new clothes page's rail is the studio one, whichever design dresses the rest of the page.
  assert.match(html, /class="rl-dlg rl-full" data-h="wood" role="dialog"/);
  assert.match(html, /data-size="M"/);
  assert.match(html, /id="f-notes"/);
  assert.ok(!/<script(?![^>]*(src=|type="application\/(ld\+)?json"))/.test(html), 'no inline script');
  const r = await post('hoodie-rail', form({ notes: 'اللون: هودي كحلي\nالمقاس: M' }));
  assert.equal(r.status, 200);
  const { orderNumber } = await j(r);
  assert.equal((await mockOrders()).find((o) => o.orderNumber === orderNumber).payload.notes, 'اللون: هودي كحلي\nالمقاس: M');
  const prev = await admin('/design-preview/street-pastel?structure=fashion');
  assert.equal(prev.status, 200);
  assert.match(await prev.text(), /class="s rail"/);
});

test('audit log cannot be edited', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(join(dir, 'zaki-pages.db'));
  assert.throws(() => d.exec(`UPDATE audit_log SET actor='x'`));
  d.close();
});

test('home: setup steps, counts and a bell that clears once read', async () => {
  const h = await j(await admin('/home'));
  assert.equal(h.steps.length, 7);
  assert.ok(h.steps.find((s: any) => s.key === 'page').done, 'pages exist by now');
  assert.ok(h.counts.pages > 0 && h.counts.orders > 0, JSON.stringify(h.counts));
  const n = await j(await admin('/notifications'));
  assert.ok(n.items.some((x: any) => x.kind === 'order'), 'a sent order shows in the drawer');
  assert.equal((await admin('/notifications/seen', { method: 'POST' })).status, 200);
  assert.equal((await j(await admin('/home'))).unread, 0);
  assert.equal((await fetch(`${BASE}/admin-api/home`)).status, 401);
});

test('analytics: a visit is split by country, device, system, app and the visitor clock', async () => {
  const fbIphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/450.0]';
  const hit = (body: object) => fetch(`${BASE}/lp-api/e`, { method: 'POST', headers: { 'user-agent': fbIphone, 'x-forwarded-for': '82.212.64.1' }, body: JSON.stringify({ p: pageId, v: 'a', u: 'facebook', ...body }) });
  const before = await j(await admin(`/analytics?days=1&pageId=${pageId}`));
  const n = (d: string, k: string) => (before.dims[d].find((r: any) => r.key === k)?.views ?? 0) as number;
  await hit({ t: 'view', w: 4, h: 21, n: 1 });
  await hit({ t: 'view', w: 9, h: 99 }); // a made-up clock is not kept
  const a = await j(await admin(`/analytics?days=1&pageId=${pageId}`));
  const v = (d: string, k: string) => (a.dims[d].find((r: any) => r.key === k)?.views ?? 0) as number;
  assert.equal(v('country', 'JO'), n('country', 'JO') + 2);
  assert.equal(v('device', 'mobile'), n('device', 'mobile') + 2);
  assert.equal(v('os', 'ios'), n('os', 'ios') + 2);
  assert.equal(v('app', 'facebook'), n('app', 'facebook') + 2);
  assert.ok(a.heat.some((c: any) => c.key === '4-21'));
  assert.ok(!a.heat.some((c: any) => c.key === '9-99'));
  assert.equal(a.totals.visitors, before.totals.visitors + 1, 'only the first load of the day is a visitor');
  for (const k of ['series', 'prevSeries', 'totals', 'prev', 'pages', 'sources']) assert.ok(k in a, k);
});

test('team: owner adds, renames, re-roles and resets; the last owner stays an owner', async () => {
  const me = await j(await admin('/me'));
  const r = await j(await admin('/users', { method: 'POST', body: JSON.stringify({ email: 'sara@x.co', password: 'first-pass-1', role: 'viewer', name: 'سارة' }) }));
  const signIn = (password: string) => fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ email: 'sara@x.co', password }) });
  const s1 = await signIn('first-pass-1');
  assert.equal(s1.status, 200);
  assert.equal((await j(s1)).name, 'سارة');
  const cookie1 = s1.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await admin(`/users/${r.id}`, { method: 'PATCH', body: JSON.stringify({ role: 'editor', password: 'second-pass-2' }) })).status, 200);
  assert.equal((await fetch(`${BASE}/admin-api/me`, { headers: { cookie: cookie1 } })).status, 401, 'a new password signs the old sessions out');
  assert.equal((await signIn('first-pass-1')).status, 401);
  assert.equal((await signIn('second-pass-2')).status, 200);
  const list = (await j(await admin('/users'))).users;
  assert.equal(list.find((u: any) => u.id === r.id).role, 'editor');
  assert.equal((await admin(`/users/${me.id}`, { method: 'PATCH', body: JSON.stringify({ role: 'editor' }) })).status, 400);
  assert.equal((await admin(`/users/${r.id}`, { method: 'PATCH', body: JSON.stringify({ role: 'king' }) })).status, 400);
});

test('my account: the look and the name are kept on the account; junk is dropped', async () => {
  const m = await j(await admin('/me', { method: 'PUT', body: JSON.stringify({ name: 'أحمد', prefs: { accent: '#7c3aed', mode: 'dark', header: 'brand', font: 'sf', size: 'l', evil: '<script>', accentX: 1 } }) }));
  assert.equal(m.name, 'أحمد');
  assert.deepEqual(m.prefs, { accent: '#7c3aed', mode: 'dark', header: 'brand', font: 'sf', size: 'l' });
  assert.deepEqual((await j(await admin('/me'))).prefs, m.prefs);
  assert.equal((await j(await admin('/home'))).name, 'أحمد');
  assert.equal((await admin('/me', { method: 'PUT', body: JSON.stringify({ prefs: { accent: 'red;}' } }) })).status, 200);
  assert.deepEqual((await j(await admin('/me'))).prefs, {});
  assert.equal((await admin('/me/password', { method: 'PUT', body: JSON.stringify({ current: 'wrong', next: 'whatever-123' }) })).status, 400);
});

test('page cards carry a picture, colour and design name; an order remembers the visitor device', async () => {
  const pages = (await j(await admin('/pages'))).pages;
  const p = pages.find((x: any) => x.id === pageId);
  assert.match(p.accent, /^#[0-9a-f]{6}$/i);
  assert.equal(typeof p.thumb, 'string');
  assert.equal(typeof p.designName, 'string');
  const orders = (await j(await admin('/orders'))).orders;
  const withVisitor = orders.find((o: any) => o.visitor?.device);
  assert.ok(withVisitor, 'an order placed after the change keeps its device');
  assert.equal(withVisitor.visitor.device, 'mobile');
  assert.ok(!('payload' in withVisitor), 'no customer data in the list');
});

test('telegram: connect a bot, find the topic, and every new order lands in it once', async () => {
  const put = (body: object) => admin('/telegram', { method: 'PUT', body: JSON.stringify(body) });
  assert.equal((await put({ token: 'not-a-token' })).status, 400);
  assert.equal((await put({ token: '123456789:AAHsomeOtherTokenThatTelegramRejects_99' })).status, 400, 'Telegram refuses an unknown token');
  assert.equal((await put({ enabled: true })).status, 400, 'cannot switch on before a bot and a group');
  const saved = await j(await put({ token: TG_TOKEN }));
  assert.equal(saved.bot, 'zaki_orders_bot');
  assert.ok(!JSON.stringify(saved).includes(TG_TOKEN), 'the token never comes back');
  const found = await j(await admin('/telegram/discover', { method: 'POST' }));
  const group = found.chats[0];
  assert.equal(group.chatId, '-1009876543210');
  assert.deepEqual(group.threads, [{ id: 7, name: 'طلبات جديدة' }]);
  const on = await j(await put({ chatId: group.chatId, chatTitle: group.title, threadId: 7, threadName: 'طلبات جديدة', enabled: true }));
  assert.equal(on.enabled, true);
  assert.equal(on.threadId, 7);

  const sends = () => graphCalls.filter((c) => c.url.endsWith('/sendMessage'));
  const before = sends().length;
  assert.equal((await admin('/telegram/test', { method: 'POST' })).status, 200);
  assert.equal(sends().length, before + 1);
  assert.equal(sends().at(-1)!.body.message_thread_id, 7);

  const key = randomUUID(), body = form({ full_name: 'سلمى تيليجرام' });
  assert.equal((await post(slug, body, key)).status, 200);
  assert.equal((await post(slug, body, key)).status, 200, 'the same press again');
  const mine = () => sends().filter((c) => String(c.body.text).includes('سلمى تيليجرام'));
  for (let i = 0; i < 40 && mine().length === 0; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(mine().length, 1, 'one message per order');
  const msg = mine()[0].body;
  assert.equal(msg.chat_id, '-1009876543210');
  assert.equal(msg.message_thread_id, 7);
  assert.equal(msg.parse_mode, 'HTML');
  assert.ok(msg.text.includes(body.phone) && msg.text.includes('عمّان'));
  // The team's format: one "label: value" per line, in this order.
  const labels = (msg.text as string).split('\n').map((l) => l.split(':')[0]);
  assert.deepEqual(labels, ['رقم الطلب', 'تاريخ الطلب', 'إسم العميل', 'رقم الهاتف', 'عنوان العميل', 'إسم المنتج', 'إسم العرض', 'السعر', 'الكمية']);
  assert.match(msg.text, /^تاريخ الطلب: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/m);
  assert.match(msg.text, /^الكمية: \d+$/m);
  assert.match(msg.text, /^السعر: [\d.]+$/m);

  await put({ customer: false });
  const quiet = form({ full_name: 'زبون مخفي' });
  const n0 = sends().length;
  await post(slug, quiet);
  for (let i = 0; i < 60 && sends().length === n0; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(sends().length, n0 + 1, 'the order still goes out');
  const last = sends().at(-1)!.body.text as string;
  assert.ok(last.includes('عمّان'), 'the city stays');
  assert.ok(!last.includes(quiet.phone) && !last.includes('زبون مخفي'), 'no customer details when switched off');

  const off = await j(await admin('/telegram', { method: 'DELETE' }));
  assert.equal(off.connected, false);
});

test('coming soon and the new name do not break the admin page', async () => {
  const html = await (await fetch(`${BASE}/admin/generate`)).text();
  assert.ok(html.includes('<title>Zaki Pages</title>'));
});

test('header leaderboard: top pages today and this week, best sellers first, at most four', async () => {
  const h = await j(await admin('/home'));
  for (const k of ['today', 'week'] as const) {
    const list = h.top[k];
    assert.ok(Array.isArray(list) && list.length <= 4, k);
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].orders > list[i].orders || (list[i - 1].orders === list[i].orders && list[i - 1].views >= list[i].views), `${k} order`);
    for (const p of list) assert.ok(typeof p.thumb === 'string' && p.slug && !('json' in p));
  }
  assert.ok(h.top.week.length >= h.top.today.length);
  assert.ok(h.top.week.some((p: any) => p.id === pageId), 'the page that took orders in the tests is on the board');
});

test('telegram: a pasted message link picks the group and the topic', async () => {
  const put = (body: object) => admin('/telegram', { method: 'PUT', body: JSON.stringify(body) });
  const link = (l: string) => admin('/telegram/link', { method: 'POST', body: JSON.stringify({ link: l }) });
  assert.equal((await put({ token: TG_TOKEN })).status, 200);
  assert.equal((await link('https://example.com/c/9876543210/7/55')).status, 400, 'not a Telegram link');
  assert.equal((await link('https://t.me/c/1111111111/7/55')).status, 400, 'a group the bot is not in');
  const r = await j(await link('https://t.me/c/9876543210/7/55'));
  assert.equal(r.chatId, '-1009876543210');
  assert.equal(r.threadId, 7);
  assert.equal(r.chatTitle, 'طلبات المتجر');
  const general = await j(await link('t.me/c/9876543210/55'));
  assert.equal(general.threadId, null, 'one number is a message in the general chat');
  const discovered = await j(await admin('/telegram/discover', { method: 'POST' }));
  assert.equal(discovered.seen, 1);
  assert.equal(discovered.privateOnly, false);
  await admin('/telegram', { method: 'DELETE' });
});

test('a missing script or picture is never cached; a found one is cached for good', async () => {
  const missing = await fetch(`${BASE}/a/lp.0000000000.js`);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  const m404 = await fetch(`${BASE}/m/00000000-0000-0000-0000-000000000000.webp`);
  assert.equal(m404.headers.get('cache-control'), 'no-store');
  const html = await (await fetch(`${BASE}/lp/${slug}`)).text();
  const script = /src="(\/a\/lp\.[0-9a-f]{10}\.js)"/.exec(html)![1];
  const ok = await fetch(BASE + script);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('cache-control') ?? '', /immutable/);
});

// ── the order-confirmation chat (سارة) ──
let chatSlug = '';
async function chatPage(): Promise<string> {
  if (chatSlug) return chatSlug;
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل مع سارة', slug: 'honey-chat', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiChat: true } : s));
  assert.equal((await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  chatSlug = c.slug;
  return chatSlug;
}
type Chat = { id: string; token: string; orderNumber: string };
async function newChat(over: object = {}, key = randomUUID()): Promise<Chat> {
  const r = await j(await post(await chatPage(), form(over), key));
  assert.ok(r.chat, JSON.stringify(r));
  return { ...r.chat, orderNumber: r.orderNumber };
}
const chatGet = (ch: { id: string }, token: string) => fetch(`${BASE}/lp-api/chat/${ch.id}`, { headers: { 'x-chat-token': token, ...ipHdr() } });
async function say(ch: Chat, text: string, ...script: Reply[]) {
  claudeScript.length = 0;
  claudeScript.push(...script);
  const r = await fetch(`${BASE}/lp-api/chat/${ch.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-token': ch.token, ...ipHdr() }, body: JSON.stringify({ text, cid: randomUUID() }) });
  if (!(r.headers.get('content-type') ?? '').includes('text/event-stream')) return { status: r.status, body: await j(r), events: [] as { ev: string; data: any }[], raw: '' };
  const raw = await r.text();
  const events = raw.split('\n\n').filter((x) => x.trim()).map((chunk) => {
    let ev = '', data = '';
    for (const l of chunk.split('\n')) { if (l.startsWith('event:')) ev = l.slice(6).trim(); if (l.startsWith('data:')) data += l.slice(5).trim(); }
    return { ev, data: data ? JSON.parse(data) : null };
  });
  return { status: r.status, body: null, events, raw };
}
const evs = (res: { events: { ev: string; data: any }[] }, name: string) => res.events.filter((e) => e.ev === name).map((e) => e.data);
const mockOrder = async (n: string) => (await mockOrders()).find((o) => o.orderNumber === n);
const review: Reply[] = [{ tools: [{ name: 'get_order_details', input: {} }] }, { text: 'تمام، عندك عبوتان والإجمالي 22 دينار مع التوصيل لعمّان. هيك صحيح؟\n[[أزرار: إي صحيح | بدي غيّر العنوان]]' }];

test('chat: off unless the page switches it on; a refused order opens nothing', async () => {
  const plain = await j(await post(slug, form()));
  assert.ok(plain.orderNumber && !plain.chat, 'a page without the chat behaves as before');
  const bad = await post(await chatPage(), form({ city: 'بيروت' }));
  assert.equal(bad.status, 400);
  assert.ok(!(await j(bad)).chat);
});

test('chat: opens on the real order with the welcome; only its token reaches it; a repeat press finds the same one', async () => {
  const key = randomUUID();
  const ch = await newChat({}, key);
  const v = await j(await chatGet(ch, ch.token));
  assert.equal(v.state, 'ACTIVE');
  assert.equal(v.order.orderNumber, ch.orderNumber);
  assert.equal(v.messages.length, 1, 'the system note that opens the talk is never shown');
  assert.match(v.messages[0].text, /^أهلاً وسهلاً فيك ❤️ يعطيك العافية! أنا سارة/);
  assert.deepEqual(v.quick, ['يلا نراجع الطلب', 'عندي سؤال عن المنتج', 'بدي أحكي مع موظف']);
  assert.equal((await chatGet(ch, 'x'.repeat(64))).status, 404, 'a guessed token reaches nothing');
  const other = await newChat();
  assert.equal((await chatGet(other, ch.token)).status, 404, 'one order\'s token does not open another order');
  const again = await j(await post(chatSlug, form(), key));
  assert.equal(again.chat.id, ch.id, 'a second press or a reload resumes, it does not open a second chat');
  assert.equal(again.orderNumber, ch.orderNumber);
  assert.ok(!JSON.stringify(v).includes('zk-test-key') && !JSON.stringify(again).includes('zk-test-key'), 'the API key never reaches the browser');
});

test('chat: a turn streams, reads the real order, and offers buttons; the model is called from the server only', async () => {
  const ch = await newChat();
  const before = claudeCalls.length;
  const res = await say(ch, 'يلا نراجع الطلب', ...review);
  assert.equal(res.status, 200);
  assert.ok(evs(res, 'delta').length >= 2, 'words arrive as they are written');
  assert.deepEqual(evs(res, 'tool').map((t) => t.name), ['get_order_details']);
  const b = evs(res, 'bubble').at(-1);
  assert.equal(b.text, 'تمام، عندك عبوتان والإجمالي 22 دينار مع التوصيل لعمّان. هيك صحيح؟');
  assert.deepEqual(b.quick, ['إي صحيح', 'بدي غيّر العنوان']);
  assert.equal(evs(res, 'done')[0].state, 'WAITING_FOR_CUSTOMER');
  const [first, second] = claudeCalls.slice(before);
  assert.equal(first._key, 'zk-test-key-never-leaves-the-server');
  assert.equal(first.model, 'glm-test', 'with no AI_MODEL set, the endpoint\'s own first model');
  assert.equal(first.stream, true);
  assert.equal(first.messages[0].role, 'system');
  assert.ok(first.tools.some((t: any) => t.type === 'function' && t.function.name === 'request_order_confirmation'));
  const result = second.messages.at(-1);
  assert.equal(result.role, 'tool');
  assert.equal(result.tool_call_id, second.messages.at(-2).tool_calls[0].id);
  assert.ok(result.content.includes(ch.orderNumber) && result.content.includes('إربد'), 'the order and the city list come from the OMS');
  assert.ok(!evs(res, 'delta').some((d) => /think|أفكر/.test(d.t)) && !b.text.includes('think'), 'reasoning never reaches the customer');
  const v = await j(await chatGet(ch, ch.token));
  assert.equal(v.messages.length, 3);
  assert.deepEqual(v.quick, ['إي صحيح', 'بدي غيّر العنوان'], 'a reload shows the same buttons');
});

test('chat: an ambiguous answer never confirms, even if the model tries', async () => {
  const ch = await newChat();
  await say(ch, 'يلا', ...review);
  const res = await say(ch, 'يمكن، خليني فكر', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'يمكن' } }] }, { text: 'ولا يهمك، خود وقتك.' });
  assert.equal(evs(res, 'confirmed').length, 0);
  assert.equal((await mockOrder(ch.orderNumber)).status ?? 'NEW', 'NEW');
  const last = claudeCalls.at(-1).messages.at(-1);
  assert.equal(last.role, 'tool');
  assert.match(JSON.parse(last.content).error, /not a clear, unconditional yes/);
  assert.equal(evs(res, 'done')[0].state, 'WAITING_FOR_CUSTOMER');
  const putWords = await say(ch, 'شو الإجمالي؟', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي أكدولي الطلب' } }] }, { text: '22 دينار' });
  assert.equal(evs(putWords, 'confirmed').length, 0, 'words the customer never wrote do not count');
});

test('chat: address and quantity changes go through the OMS, re-priced there; a bad city changes nothing', async () => {
  const ch = await newChat();
  await say(ch, 'يلا', ...review);
  const addr = await say(ch, 'إي صحيح، العنوان الجديد إربد شارع الجامعة 12', { tools: [{ name: 'update_delivery_address', input: { city: 'إربد', address: 'شارع الجامعة 12' } }] }, { text: 'تمام، حدثنا العنوان بنجاح ❤️' });
  assert.equal(evs(addr, 'order')[0].city, 'إربد');
  assert.equal((await mockOrder(ch.orderNumber)).payload.address, 'شارع الجامعة 12');
  const qty = await say(ch, 'بدي عبوة وحدة بس', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-h1' } }] }, { text: 'تمام، صارت عبوة وحدة.' });
  const o = evs(qty, 'order').at(-1);
  assert.equal(o.items[0].offerName, 'عبوة واحدة');
  assert.equal(o.cod, 18, '15 for one jar + 3 delivery to Irbid, computed by the OMS');
  const price = await say(ch, 'وقديش التلاتة؟', { tools: [{ name: 'calculate_order_total', input: { offer_id: 'of-h3' } }] }, { text: '45 دينار' });
  assert.ok(evs(price, 'order').length === 0, 'pricing an alternative changes nothing');
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /\\"cod\\":45/);
  await say(ch, 'بيروت', { tools: [{ name: 'update_delivery_address', input: { city: 'بيروت', address: 'الحمرا شارع 1' } }] }, { text: 'هالمدينة مش موجودة.' });
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /OMS refused \(400\)/);
  assert.equal((await mockOrder(ch.orderNumber)).payload.city, 'إربد');
});

test('chat: a clear yes confirms once in the OMS, after the customer heard the latest order', async () => {
  const ch = await newChat();
  await say(ch, 'يلا', ...review);
  // A change, then a yes with no summary in between: refused, the customer has not heard the new amount.
  await say(ch, 'بدي تلات عبوات', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-h3' } }] }, { text: 'تمام، غيّرتها.' });
  const early = await say(ch, 'إي أكدولي الطلب', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي أكدولي الطلب' } }] }, { text: 'قبل ما أكد: صارت تلات عبوات وعبوة هدية بـ 45 دينار مع التوصيل. منأكد؟' });
  assert.equal(evs(early, 'confirmed').length, 0);
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /has not been told the current amount payable/);
  const yes = await say(ch, 'إي أكدولي الطلب', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي أكدولي الطلب' } }] }, { text: 'تم تأكيد طلبك ❤️' });
  const card = evs(yes, 'confirmed')[0];
  assert.equal(card.orderNumber, ch.orderNumber);
  assert.equal(card.confirmationStatus, 'CONFIRMED');
  assert.equal(card.cod, 45);
  assert.equal(evs(yes, 'done')[0].state, 'CONFIRMED');
  assert.equal((await mockOrder(ch.orderNumber)).status, 'CONFIRMED');
  const twice = await say(ch, 'أكدوه كمان مرة', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'أكدوه' } }] }, { text: 'طلبك مؤكد من قبل.' });
  assert.equal(evs(twice, 'confirmed').length, 0, 'no second confirmation');
  assert.equal((await mockOrder(ch.orderNumber)).log.filter((l: string) => l.endsWith('تأكيد')).length, 1);
  assert.equal((await j(await chatGet(ch, ch.token))).state, 'CONFIRMED', 'a reload shows the confirmed order');
});

test('chat: with «الطلبات التي يؤكدها المساعد تصل كطلبات جديدة» on, the customer\'s yes leaves the order new in the OMS', async () => {
  const before = await j(await admin('/settings'));
  assert.equal(!!before.botConfirmsAsNew, false, 'off unless the owner turns it on');
  const saved = await j(await admin('/settings', { method: 'PUT', body: JSON.stringify({ ...before, botConfirmsAsNew: true }) }));
  assert.equal(saved.botConfirmsAsNew, true);
  try {
    const ch = await newChat();
    await say(ch, 'يلا', ...review);
    const yes = await say(ch, 'إي أكدولي الطلب', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي أكدولي الطلب' } }] }, { text: 'تمام ❤️ الفريق رح يتصل فيك ليأكد الطلب.' });
    assert.equal(evs(yes, 'confirmed').length, 0, 'the chat does not say confirmed');
    assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /stays a new order/);
    const o = await mockOrder(ch.orderNumber);
    assert.notEqual(o.status, 'CONFIRMED');
    assert.equal((o.log ?? []).filter((l: string) => l.endsWith('تأكيد')).length, 0, 'no confirm call reached the OMS');
    await say(ch, 'أكدوه', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'أكدوه' } }] }, { text: 'الفريق رح يتصل فيك.' });
    assert.notEqual((await mockOrder(ch.orderNumber)).status, 'CONFIRMED', 'asking again changes nothing');
  } finally { await admin('/settings', { method: 'PUT', body: JSON.stringify(before) }); }
});

test('chat: sizes and colours change per piece through the OMS door; a new offer needs a choice for each piece', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'قميص مع سارة', slug: 'shirt-chat', productId: 'prod-shirt', structure: 'offer-first', design: 'cod-clean' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiChat: true } : s));
  await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) });
  await admin(`/pages/${c.id}/publish`, { method: 'POST' });
  const r = await j(await post(c.slug, form({ offerId: 'of-s1', units: ['v-s-black'] })));
  const ch: Chat = { ...r.chat, orderNumber: r.orderNumber };
  await say(ch, 'يلا', { tools: [{ name: 'get_order_details', input: {} }] }, { text: 'قميص S · أسود. صحيح؟' });
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /S · أسود/, 'the model reads each piece\'s choice');
  await say(ch, 'بدي قطعتين', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-s2' } }] }, { text: 'شو المقاس واللون للتانية؟' });
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /needs one for each/);
  assert.equal((await mockOrder(ch.orderNumber)).payload.offerId, 'of-s1', 'nothing changed');
  const qty = await say(ch, 'التانية XL أسود', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-s2', units: ['v-s-black', 'v-xl-black'] } }] }, { text: 'تمام.' });
  assert.equal(evs(qty, 'order').at(-1).total, 24, '22 for two + 2 for the XL, from the OMS');
  assert.deepEqual((await mockOrder(ch.orderNumber)).units, ['v-s-black', 'v-xl-black']);
  await say(ch, 'خلي الأولى كحلي', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-s2', units: ['v-s-navy', 'v-xl-black'] } }] }, { text: 'تمام.' });
  assert.deepEqual((await mockOrder(ch.orderNumber)).units, ['v-s-navy', 'v-xl-black'], 'the same offer, only the choices');
  await say(ch, 'M أبيض', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-s2', units: ['v-m-white', 'v-xl-black'] } }] }, { text: 'نفد.' });
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /OMS refused \(400\)/);
  await say(ch, 'وحدة بس', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-s1', units: ['v-s-navy', 'v-xl-black'] } }] }, { text: 'كم قطعة؟' });
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /This offer has 1 piece/);
  await fetch(`${MOCK}/__mock/variant`, { method: 'POST', body: JSON.stringify({ productId: 'prod-shirt', reset: true }) });
});

test('chat: when the OMS cannot confirm, the customer is never told it is confirmed', async () => {
  const ch = await newChat();
  await say(ch, 'يلا', ...review);
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: true }) });
  try {
    const res = await say(ch, 'إي صحيح أكدولي', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي صحيح أكدولي' } }] }, { text: 'ما قدرت أكد هلأ.' });
    assert.equal(evs(res, 'confirmed').length, 0);
    assert.notEqual(evs(res, 'done')[0].state, 'CONFIRMED');
    assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /not reachable/);
  } finally { await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: false }) }); }
  assert.equal((await mockOrder(ch.orderNumber)).status ?? 'NEW', 'NEW');
});

test('chat: cancel, a callback and a person each reach the OMS, and the team hears about it', async () => {
  const cancel = await newChat();
  const c1 = await say(cancel, 'بدي ألغي الطلب', { tools: [{ name: 'request_order_cancellation', input: { reason: 'غيّر رأيه', customer_words: 'بدي ألغي الطلب' } }] }, { text: 'تمام، لغينا الطلب.' });
  assert.equal(evs(c1, 'done')[0].state, 'REJECTED');
  assert.equal((await mockOrder(cancel.orderNumber)).status, 'REJECTED');
  const call = await newChat();
  const c2 = await say(call, 'اتصلوا فيني بكرا الصبح', { tools: [{ name: 'schedule_callback', input: { when: 'بكرا الصبح' } }] }, { text: 'أكيد، رح يتصلوا فيك بكرا الصبح.' });
  assert.equal(evs(c2, 'done')[0].state, 'CALLBACK_REQUESTED');
  assert.equal((await mockOrder(call.orderNumber)).status, 'FOLLOW_UP_REQUIRED');
  const tg = (body: object) => admin('/telegram', { method: 'PUT', body: JSON.stringify(body) });
  await tg({ token: TG_TOKEN });
  await tg({ chatId: '-1009876543210', chatTitle: 'طلبات المتجر', threadId: 7, threadName: 'طلبات جديدة', enabled: true });
  try {
    const human = await newChat();
    const c3 = await say(human, 'بدي أحكي مع موظف', { tools: [{ name: 'transfer_to_human', input: { reason: 'طلب موظف' } }] }, { text: 'أكيد، حدا من الفريق رح يتواصل معك.' });
    assert.equal(evs(c3, 'done')[0].state, 'HUMAN_HANDOFF');
    assert.match((await mockOrder(human.orderNumber)).log.at(-1), /طلب موظف/);
    await waitFor(async () => graphCalls.some((g) => g.url.endsWith('/sendMessage') && String(g.body.text).includes('بدو موظف') && String(g.body.text).includes(human.orderNumber)));
  } finally { await admin('/telegram', { method: 'DELETE' }); }
});

test('chat: an order cancelled by the team is noticed; an old chat is closed; limits hold', async () => {
  const ch = await newChat();
  await fetch(`${MOCK}/__mock/status`, { method: 'POST', body: JSON.stringify({ orderNumber: ch.orderNumber, status: 'CANCELLED' }) });
  const res = await say(ch, 'وين صار طلبي؟', { text: 'طلبك انلغى من الفريق.' });
  assert.equal(evs(res, 'done')[0].state, 'REJECTED');
  assert.ok(claudeCalls.at(-1).messages.some((m: any) => m.role === 'user' && String(m.content).includes('(رسالة من النظام) حالة الطلب') && String(m.content).includes('CANCELLED')), 'the model hears it as a marked system note');

  const long = await say(await newChat(), 'ا'.repeat(1001));
  assert.equal(long.status, 400);

  const old = await newChat();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'zaki-pages.db'));
  db.exec('PRAGMA busy_timeout=5000'); // the server may be mid-write
  db.prepare('UPDATE chat_sessions SET expires_at=? WHERE id=?').run(Date.now() - 1000, old.id);
  db.close();
  assert.equal((await j(await chatGet(old, old.token))).state, 'EXPIRED');
  const late = await say(old, 'مرحبا');
  assert.equal(late.status, 410);
  assert.match(late.body.error, /انتهت مدة/);
});

test('chat: three off-topic messages in a row close it; one on-topic message starts the count again; the order is untouched; a publisher lifts it', async () => {
  const ch = await newChat();
  const row = async () => j(await admin(`/chats/${ch.id}`));
  const offTopic = async (n: number) => {
    for (let i = 0; i < n; i++) {
      topicScript.push('OFF');
      const r = await say(ch, `شو رأيك بالطقس اليوم ${i}؟`, { text: 'أنا هون مشان طلبك 🙂 منكمّل؟' });
      assert.equal(r.status, 200);
      assert.ok(evs(r, 'bubble').some((b) => b.text.includes('مشان طلبك')), 'below the limit the assistant still answers');
    }
  };
  await offTopic(2);
  assert.equal((await row()).offtopic, 2);
  // Quality gate: one message about the order resets the run to zero.
  topicScript.push('ON');
  await say(ch, 'قديش أجرة التوصيل؟', { text: 'التوصيل لعمّان 2.5 دينار.' });
  assert.equal((await row()).offtopic, 0, 'an on-topic message resets the count');
  const label = topicCalls.at(-1);
  assert.equal(label._key, 'zk-test-key-never-leaves-the-server');
  assert.ok(!('tools' in label) && label.temperature === 0, 'a small request of its own, with no tools');
  assert.match(label.messages[1].content, /قديش أجرة التوصيل؟/);
  assert.match(label.messages[1].content, /أنا هون مشان طلبك/, 'it sees what the assistant asked last, so a short answer counts as on topic');
  // A label the model could not give leaves the count as it is.
  await offTopic(1);
  topicScript.push('…');
  await say(ch, 'ههه', { text: 'منكمّل بالطلب؟' });
  assert.equal((await row()).offtopic, 1);
  await offTopic(1);
  assert.equal((await row()).offtopic, 2);

  const tg = (body: object) => admin('/telegram', { method: 'PUT', body: JSON.stringify(body) });
  await tg({ token: TG_TOKEN });
  await tg({ chatId: '-1009876543210', chatTitle: 'طلبات المتجر', threadId: 7, threadName: 'طلبات جديدة', enabled: true });
  try {
    const calls = claudeCalls.length;
    topicScript.push('OFF');
    const tenth = await say(ch, 'احكيلي نكتة', { text: 'هالرد ما لازم يوصل' });
    assert.equal(claudeCalls.length, calls, 'the third stops the assistant: the model is not asked to reply');
    assert.deepEqual(evs(tenth, 'bubble').map((b) => b.text), ['شكرًا إلك 🙏 هالمحادثة انسكّرت هون، وفريقنا بيتواصل معك إذا في شي بخصوص طلبك.'], 'one neutral closing line');
    assert.equal(evs(tenth, 'done')[0].state, 'CLOSED');
    await waitFor(async () => graphCalls.some((g) => g.url.endsWith('/sendMessage') && String(g.body.text).includes('خارج الموضوع') && String(g.body.text).includes(ch.orderNumber)));
  } finally { await admin('/telegram', { method: 'DELETE' }); }
  const v = await j(await chatGet(ch, ch.token));
  assert.equal(v.state, 'CLOSED', 'the customer sees a closed chat');
  assert.deepEqual(v.quick, []);
  assert.equal(v.messages.filter((m: any) => m.text.includes('هالمحادثة انسكّرت هون')).length, 1, 'the closing line is said once');
  const labels = topicCalls.length;
  const more = await say(ch, 'مرحبا؟');
  assert.equal(more.status, 410);
  assert.equal(topicCalls.length, labels, 'nothing is sent to the model once blocked');
  const o = await mockOrder(ch.orderNumber);
  assert.equal(o.status ?? 'NEW', 'NEW', 'the order is untouched: not cancelled, not confirmed');
  assert.ok(!(o.log ?? []).length, 'and nothing was asked of the OMS for it');

  const list = await j(await admin('/chats?state=BLOCKED'));
  assert.ok(list.blocked >= 1 && list.chats.some((c: any) => c.id === ch.id && c.blocked), 'labelled in the admin list');
  assert.ok(list.chats.every((c: any) => c.blocked));
  assert.equal((await row()).blocked, true);

  const editor = await fetch(`${BASE}/admin-api/chats/${ch.id}/unblock`, { method: 'POST', headers: { cookie: await loginAs('editor@x.co') } });
  assert.equal(editor.status, 403, 'only a publisher or the owner lifts it');
  assert.equal((await admin(`/chats/${ch.id}/unblock`, { method: 'POST' })).status, 200);
  const lifted = await row();
  assert.equal(lifted.blocked, false); assert.equal(lifted.offtopic, 0);
  assert.equal((await j(await chatGet(ch, ch.token))).state, 'WAITING_FOR_CUSTOMER');
  const back = await say(ch, 'تمام نكمل الطلب', { text: 'أكيد، منراجع الطلب سوا.' });
  assert.equal(back.status, 200);
  assert.ok(evs(back, 'bubble').some((b) => b.text === 'أكيد، منراجع الطلب سوا.'), 'the assistant answers again');
  assert.ok(claudeCalls.at(-1).messages.some((m: any) => m.role === 'user' && String(m.content).includes('رجّع فتح هالمحادثة')), 'and hears that the team reopened it');
  assert.equal(topicScript.length, 0);
});

test('chat: a customer fooling around or abusive is closed at once, with the same neutral line; the team hears why', async () => {
  const ch = await newChat();
  const tg = (body: object) => admin('/telegram', { method: 'PUT', body: JSON.stringify(body) });
  await tg({ token: TG_TOKEN });
  await tg({ chatId: '-1009876543210', chatTitle: 'طلبات المتجر', threadId: 7, threadName: 'طلبات جديدة', enabled: true });
  try {
    const calls = claudeCalls.length;
    topicScript.push('TROLL');
    const r = await say(ch, 'انتي غبية ولا شو', { text: 'هالرد ما لازم يوصل' });
    assert.equal(claudeCalls.length, calls, 'the model is not asked to reply');
    assert.deepEqual(evs(r, 'bubble').map((b) => b.text), ['شكرًا إلك 🙏 هالمحادثة انسكّرت هون، وفريقنا بيتواصل معك إذا في شي بخصوص طلبك.']);
    assert.equal(evs(r, 'done')[0].state, 'CLOSED');
    await waitFor(async () => graphCalls.some((g) => g.url.endsWith('/sendMessage') && String(g.body.text).includes('عم يتهبّل') && String(g.body.text).includes(ch.orderNumber)));
  } finally { await admin('/telegram', { method: 'DELETE' }); }
  assert.equal((await say(ch, 'مرحبا؟')).status, 410);
  const o = await mockOrder(ch.orderNumber);
  assert.equal(o.status ?? 'NEW', 'NEW', 'the order is untouched');
  assert.equal(topicScript.length, 0);
});

// ── the assistant screen ──
async function adminSay(id: string, text: string, ...script: Reply[]) {
  claudeScript.length = 0;
  claudeScript.push(...script);
  const r = await admin(`/assistant/test/${id}/messages`, { method: 'POST', body: JSON.stringify({ text }) });
  const raw = await r.text();
  const events = raw.split('\n\n').filter((x) => x.trim()).map((chunk) => {
    let ev = '', data = '';
    for (const l of chunk.split('\n')) { if (l.startsWith('event:')) ev = l.slice(6).trim(); if (l.startsWith('data:')) data += l.slice(5).trim(); }
    return { ev, data: data ? JSON.parse(data) : null };
  });
  return { status: r.status, events };
}
const putProfile = (p: object) => admin('/assistant', { method: 'PUT', body: JSON.stringify(p) });

test('assistant: the owner gives it a name, a face, a welcome and a personality, and the chat uses them', async () => {
  const start = await j(await admin('/assistant'));
  assert.equal(start.status.configured, true);
  assert.equal(start.profile.name, 'سارة');
  assert.equal((await putProfile({ name: 'ليلى', avatar: 'javascript:alert(1)' })).status, 400, 'a picture must be a real picture');
  const saved = await putProfile({ name: 'ليلى', subtitle: 'خدمة الزبائن', avatar: 'https://cdn.example.com/layla.png', welcome: 'هلا فيك! أنا {الاسم}، خلينا نراجع طلبك؟', quick: ['يلا', 'عندي سؤال'], persona: 'متجرنا اسمه «بيت العسل» والتوصيل خلال يومين.', allPages: false });
  assert.equal(saved.status, 200);
  try {
    const ch = await newChat();
    const v = await j(await chatGet(ch, ch.token));
    assert.deepEqual(v.agent, { name: 'ليلى', subtitle: 'خدمة الزبائن', avatar: 'https://cdn.example.com/layla.png', avatarY: 30 });
    assert.equal(v.messages[0].text, 'هلا فيك! أنا ليلى، خلينا نراجع طلبك؟');
    assert.deepEqual(v.quick, ['يلا', 'عندي سؤال']);
    await say(ch, 'مرحبا', { text: 'أهلين' });
    const sys = claudeCalls.at(-1).messages[0].content as string;
    assert.match(sys, /^You are ليلى,/);
    assert.ok(sys.includes('<owner_notes>') && sys.includes('بيت العسل'), 'the personality reaches the model');
    assert.ok(sys.indexOf('request_order_confirmation') < sys.indexOf('<owner_notes>'), 'the fixed rules come first and win');
  } finally { await putProfile({}); }
});

test('assistant: put in charge of all pages, it opens on a page whose form never asked', async () => {
  const before = await j(await post(slug, form()));
  assert.ok(!before.chat);
  await putProfile({ allPages: true });
  try {
    const r = await j(await post(slug, form()));
    assert.ok(r.chat?.id, 'the chat opened on a page without the switch');
  } finally { await putProfile({}); }
});

test('assistant: a test chat runs on real prices, writes no order and reaches nobody', async () => {
  const ordersBefore = (await mockOrders()).length;
  const t = await j(await admin('/assistant/test', { method: 'POST', body: JSON.stringify({ productId: 'prod-honey' }) }));
  const v = await j(await admin(`/assistant/test/${t.id}`));
  assert.match(v.sandboxOrder.orderNumber, /^TEST-/);
  assert.equal(v.sandboxOrder.cod, 22, 'the OMS quote for the default offer');
  assert.equal(v.messages.length, 1);
  const changed = await adminSay(t.id, 'بدي عبوة وحدة', { tools: [{ name: 'update_order_quantity', input: { offer_id: 'of-h1' } }] }, { text: 'صارت عبوة وحدة بـ 17.5 دينار مع التوصيل. منأكد؟' });
  const done = changed.events.find((e) => e.ev === 'tool_done')!.data;
  assert.deepEqual([done.name, done.ok], ['update_order_quantity', true]);
  const after = await j(await admin(`/assistant/test/${t.id}`));
  assert.equal(after.sandboxOrder.items[0].offerName, 'عبوة واحدة');
  assert.equal(after.sandboxOrder.cod, 17.5, '15 + 2.5 delivery to Amman, priced by the OMS');
  await adminSay(t.id, 'وين بتوصلوا؟', { tools: [{ name: 'get_order_details', input: {} }] }, { text: 'لعمّان، والإجمالي 17.5 دينار.' });
  const yes = await adminSay(t.id, 'إي أكدولي الطلب', { tools: [{ name: 'request_order_confirmation', input: { customer_words: 'إي أكدولي الطلب' } }] }, { text: 'تم ❤️' });
  assert.ok(yes.events.some((e) => e.ev === 'confirmed'), 'the same gates as a real chat, and it passes them');
  assert.equal((await mockOrders()).length, ordersBefore, 'no order was written in the OMS');
  const list = await j(await admin('/chats'));
  assert.ok(!list.chats.some((c: any) => c.id === t.id), 'test chats stay out of the conversation log');
  assert.equal((await fetch(`${BASE}/lp-api/chat/${t.id}`, { headers: { 'x-chat-token': 'x' } })).status, 404, 'a test chat is not reachable from a page');
});

test('assistant: a test chat is blocked by off-topic messages the same way, and lifted the same way', async () => {
  const t = await j(await admin('/assistant/test', { method: 'POST', body: JSON.stringify({ productId: 'prod-honey' }) }));
  for (let i = 0; i < 2; i++) { topicScript.push('OFF'); assert.equal((await adminSay(t.id, `مين ربح المباراة ${i}؟`, { text: 'أنا هون مشان طلبك.' })).status, 200); }
  const calls = claudeCalls.length;
  topicScript.push('OFF');
  const third = await adminSay(t.id, 'احكيلي نكتة', { text: 'ما لازم يوصل' });
  assert.equal(claudeCalls.length, calls);
  assert.equal(third.events.find((e) => e.ev === 'done')!.data.state, 'CLOSED');
  const v = await j(await admin(`/assistant/test/${t.id}`));
  assert.equal(v.blocked, true); assert.equal(v.state, 'CLOSED');
  const refused = await admin(`/assistant/test/${t.id}/messages`, { method: 'POST', body: JSON.stringify({ text: 'مرحبا' }) });
  assert.equal(refused.status, 410);
  assert.match((await j(refused)).error, /محظورة/);
  assert.equal((await admin(`/chats/${t.id}/unblock`, { method: 'POST' })).status, 200);
  assert.equal((await j(await admin(`/assistant/test/${t.id}`))).blocked, false);
  assert.equal((await adminSay(t.id, 'تمام نكمل', { text: 'يلا' })).status, 200);
  assert.equal(topicScript.length, 0);
});

test('assistant: the conversation log shows each real chat with its tools', async () => {
  const list = await j(await admin('/chats'));
  assert.ok(list.chats.length > 0);
  assert.ok((list.counts.CONFIRMED ?? 0) >= 1);
  const confirmed = await j(await admin('/chats?state=CONFIRMED'));
  assert.ok(confirmed.chats.every((c: any) => c.state === 'CONFIRMED'));
  const one = await j(await admin(`/chats/${confirmed.chats[0].id}`));
  const kinds = new Set(one.messages.map((m: any) => m.kind));
  assert.ok(kinds.has('user') && kinds.has('assistant') && kinds.has('tool') && kinds.has('result'));
  assert.ok(one.messages.some((m: any) => m.kind === 'tool' && m.text.startsWith('request_order_confirmation(')));
});

test('assistant: each landing page has its own persona and instructions; sizes and colours are recorded', async () => {
  const pg = await chatPage();
  const list = await j(await admin('/pages'));
  const page = (list.pages ?? list).find((p: any) => p.slug === pg);
  const d = await j(await admin(`/pages/${page.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiName: 'نور', aiWelcome: 'هلا! أنا {الاسم} من قسم الملابس، خلينا نختار المقاس؟', aiPrompt: 'هالصفحة لبيع ملابس. اسأل عن المقاس (S, M, L) واللون (أسود، أبيض).' } : s));
  assert.equal((await admin(`/pages/${page.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${page.id}/publish`, { method: 'POST' })).status, 200);

  const ch = await newChat();
  const v = await j(await chatGet(ch, ch.token));
  assert.equal(v.agent.name, 'نور', "the page's own name");
  assert.equal(v.messages[0].text, 'هلا! أنا نور من قسم الملابس، خلينا نختار المقاس؟');
  const res = await say(ch, 'بدي L أسود', { tools: [{ name: 'record_order_details', input: { details: 'المقاس: L، اللون: أسود' } }] }, { text: 'تمام، L أسود.' });
  assert.deepEqual(res.events.find((e) => e.ev === 'details')?.data, { details: 'المقاس: L، اللون: أسود' });
  const sys = claudeCalls.at(-1).messages[0].content as string;
  assert.match(sys, /^You are نور,/);
  assert.ok(sys.includes('<page_notes>') && sys.includes('المقاس (S, M, L)'), "the page's instructions reach the model");
  const log = await j(await admin('/chats'));
  assert.equal(log.chats.find((c: any) => c.orderNumber === ch.orderNumber).details, 'المقاس: L، اللون: أسود');

  // A test chat as this page reads the draft: a change shows before it is published.
  const d2 = await j(await admin(`/pages/${page.id}`));
  d2.content.sections = d2.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiName: 'ريم' } : s));
  await admin(`/pages/${page.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d2.content, baseRev: d2.rev }) });
  const t = await j(await admin('/assistant/test', { method: 'POST', body: JSON.stringify({ pageId: page.id }) }));
  const tv = await j(await admin(`/assistant/test/${t.id}`));
  assert.equal(tv.agent.name, 'ريم');
  assert.equal(tv.sandboxOrder.items[0].productId, 'prod-honey', "the page's own product");
  const live = await newChat();
  assert.equal((await j(await chatGet(live, live.token))).agent.name, 'نور', 'customers keep the published persona until it is published again');
  // Back to the general assistant for the tests after this one.
  const d3 = await j(await admin(`/pages/${page.id}`));
  d3.content.sections = d3.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiName: '', aiWelcome: '', aiPrompt: '' } : s));
  await admin(`/pages/${page.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d3.content, baseRev: d3.rev }) });
  await admin(`/pages/${page.id}/publish`, { method: 'POST' });
});

// ── «رسائل اللاندينج» (§11): every conversation in the OMS inbox, and the team answering from there ──
const mockThread = async (sessionId: string) => ((await j(await fetch(`${MOCK}/__mock/chat`))).threads as any[]).find((t) => t.sessionId === sessionId);
const staffPoll = async (ch: Chat, after = 0) => j(await fetch(`${BASE}/lp-api/chat/${ch.id}/staff?after=${after}`, { headers: { 'x-chat-token': ch.token, ...ipHdr() } }));

test('inbox: every line reaches the OMS from the welcome on — the customer’s and the assistant’s words, never a tool call', async () => {
  const ch = await newChat();
  await waitFor(async () => (await mockThread(ch.id))?.lines.length === 1);
  const t0 = await mockThread(ch.id);
  assert.equal(t0.lines[0].role, 'bot', 'the welcome opens the thread');
  assert.equal(t0.meta.orderNumber, ch.orderNumber);
  assert.equal(t0.meta.mode, 'confirm');
  assert.equal(t0.meta.page.slug, chatSlug);
  assert.equal(t0.meta.page.url, `${BASE}/lp/${chatSlug}`);
  assert.equal(t0.meta.customerName, 'أحمد علي');
  assert.ok(t0.meta.customerPhone, 'the phone the customer gave goes with the thread');
  await say(ch, 'يلا نراجع الطلب', ...review);
  await waitFor(async () => (await mockThread(ch.id))?.lines.length === 3);
  const t = await mockThread(ch.id);
  assert.deepEqual(t.lines.map((l: any) => l.role), ['bot', 'customer', 'bot']);
  assert.equal(t.lines[1].text, 'يلا نراجع الطلب');
  assert.ok(!JSON.stringify(t).includes('get_order_details') && !JSON.stringify(t).includes('[[أزرار'), 'no tool call and no button markup reach the inbox');
  // Lines are sent once: the ids never repeat however many relays it took.
  assert.equal(new Set(t.lines.map((l: any) => l.id)).size, t.lines.length);
  // A test chat from the owner's screen reaches no inbox.
  const before = (await j(await fetch(`${MOCK}/__mock/chat`))).threads.length;
  assert.equal((await admin('/assistant/test', { method: 'POST', body: JSON.stringify({ productId: 'prod-honey' }) })).status, 200);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal((await j(await fetch(`${MOCK}/__mock/chat`))).threads.length, before);
});

test('inbox: a staff reply reaches the window; the assistant stays silent until the team gives the conversation back', async () => {
  const ch = await newChat();
  await waitFor(async () => !!(await mockThread(ch.id)));
  assert.equal((await staffPoll(ch)).staff, false);
  await fetch(`${MOCK}/__mock/chat/reply`, { method: 'POST', body: JSON.stringify({ sessionId: ch.id, text: 'أهلين، معك ريم من فريق الدعم' }) });
  await waitFor(async () => (await staffPoll(ch)).messages.length === 1);
  const p = await staffPoll(ch);
  assert.equal(p.staff, true);
  assert.equal(p.messages[0].text, 'أهلين، معك ريم من فريق الدعم');
  assert.equal(p.messages[0].by, 'staff');
  assert.deepEqual((await staffPoll(ch, p.messages[0].id)).messages, [], 'nothing again after the last one seen');
  // A reload shows it too, labelled, with no buttons from the assistant while the team holds the conversation.
  const v = await j(await chatGet(ch, ch.token));
  assert.equal(v.staff, true);
  assert.deepEqual(v.messages.at(-1), { id: p.messages[0].id, role: 'assistant', by: 'staff', text: 'أهلين، معك ريم من فريق الدعم', at: v.messages.at(-1).at });
  assert.deepEqual(v.quick, []);
  // The customer writes: the team gets it, the model is not asked at all.
  const calls = claudeCalls.length, labels = topicCalls.length;
  const r = await say(ch, 'إيمتى بيوصل الطلب؟', { text: 'ما لازم ينقال' });
  assert.equal(r.status, 200);
  assert.equal(evs(r, 'staff').length, 1);
  assert.equal(evs(r, 'bubble').length, 0, 'the assistant says nothing');
  assert.equal(claudeCalls.length, calls);
  assert.equal(topicCalls.length, labels, 'not even the topic check runs');
  await waitFor(async () => (await mockThread(ch.id)).lines.some((l: any) => l.text === 'إيمتى بيوصل الطلب؟'));
  // «رجّع للبوت»: the next message gets an answer, and the model has read what the team said.
  await fetch(`${MOCK}/__mock/chat/resume`, { method: 'POST', body: JSON.stringify({ sessionId: ch.id }) });
  await waitFor(async () => (await staffPoll(ch)).staff === false);
  const back = await say(ch, 'تمام شكرًا', { text: 'العفو! إذا بدك شي تاني أنا هون.' });
  assert.equal(evs(back, 'bubble').at(-1).text, 'العفو! إذا بدك شي تاني أنا هون.');
  const seen = JSON.stringify(claudeCalls.at(-1).messages);
  assert.ok(seen.includes('أهلين، معك ريم من فريق الدعم'), 'the team’s reply is in the conversation the model reads');
  assert.ok(seen.includes('الفريق رجّعلك هالمحادثة'), 'and so is the hand-back');
  await waitFor(async () => (await mockThread(ch.id)).lines.some((l: any) => l.text === 'العفو! إذا بدك شي تاني أنا هون.'));
});

test('inbox: a staff reply to a conversation the assistant closed opens it again', async () => {
  const ch = await newChat();
  await waitFor(async () => !!(await mockThread(ch.id)));
  await say(ch, 'خلص شكرا', { tools: [{ name: 'end_chat_session', input: {} }] }, { text: 'مع السلامة' });
  assert.equal((await j(await chatGet(ch, ch.token))).state, 'CLOSED');
  await fetch(`${MOCK}/__mock/chat/reply`, { method: 'POST', body: JSON.stringify({ sessionId: ch.id, text: 'بس سؤال صغير عن العنوان' }) });
  await waitFor(async () => (await staffPoll(ch)).state === 'WAITING_FOR_CUSTOMER');
  const r = await say(ch, 'تفضلي');
  assert.equal(r.status, 200, 'the customer can answer the team');
});

test('inbox: an OMS without the door, or one that is down, never breaks the chat; the lines follow once it is back', async () => {
  await fetch(`${MOCK}/__mock/chat-off`, { method: 'POST', body: JSON.stringify({ off: true }) });
  let ch: Chat;
  try {
    ch = await newChat();
    const r = await say(ch, 'مرحبا', { text: 'أهلين فيك' });
    assert.equal(evs(r, 'bubble').at(-1).text, 'أهلين فيك', 'the assistant answers as before');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await mockThread(ch.id), undefined);
  } finally {
    await fetch(`${MOCK}/__mock/chat-off`, { method: 'POST', body: JSON.stringify({ off: false }) });
  }
  // The door arrives (a newer OMS): after the short rest, everything that waited goes, in order.
  await waitFor(async () => (await mockThread(ch!.id))?.lines.length === 3, 15000);
  assert.deepEqual((await mockThread(ch!.id)).lines.map((l: any) => l.role), ['bot', 'customer', 'bot']);
  // Down for a moment: the turn still answers, and the line is retried until it lands.
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: true }) });
  let r2;
  try { r2 = await say(ch!, 'سؤال تاني', { text: 'تفضل' }); } finally { await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: false }) }); }
  assert.equal(evs(r2, 'bubble').at(-1).text, 'تفضل');
  await waitFor(async () => (await mockThread(ch!.id))?.lines.length === 5, 20000);
});

test("assistant: a page's own product information reaches the assistant's product answers", async () => {
  const pg = await chatPage();
  const list = await j(await admin('/pages'));
  const page = (list.pages ?? list).find((p: any) => p.slug === pg);
  const d = await j(await admin(`/pages/${page.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiInfo: { description: 'عسل سدر جبلي خام من مناحل الجنوب.', usage: 'ملعقة على الريق كل يوم.', faq: [{ q: 'هل هو مبستر؟', a: 'لا، خام وما انبستر.' }, { q: '', a: 'سؤال فاضي ما بيتسجّل' }] } } : s));
  assert.equal((await admin(`/pages/${page.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  const t = await j(await admin('/assistant/test', { method: 'POST', body: JSON.stringify({ pageId: page.id }) }));
  await adminSay(t.id, 'كيف بستعمله وهل هو مبستر؟', { tools: [{ name: 'get_product_information', input: {} }] }, { text: 'ملعقة على الريق، وهو خام.' });
  const result = JSON.parse(claudeCalls.at(-1).messages.at(-1).content);
  assert.equal(result.name, 'عسل السدر الجبلي', 'the order system data stays');
  assert.equal(result.from_store_owner.description, 'عسل سدر جبلي خام من مناحل الجنوب.');
  assert.equal(result.from_store_owner.usage, 'ملعقة على الريق كل يوم.');
  assert.deepEqual(result.from_store_owner.faq, [{ q: 'هل هو مبستر؟', a: 'لا، خام وما انبستر.' }], 'an empty question is left out');
  assert.ok(!('warranty' in result.from_store_owner), 'empty fields are left out');
  assert.ok(Array.isArray(result.offers), 'prices still come from the order system');
});

test('products: each product carries its own information for the assistant, on every page that sells it', async () => {
  const list = await j(await admin('/product-info'));
  const honey = list.products.find((p: any) => p.id === 'prod-honey');
  assert.ok(honey && honey.pages >= 1, 'every product of the order system, with its landing pages counted');
  assert.equal(honey.filled, 0);

  const suggest = await j(await admin('/product-info/prod-honey/suggest'));
  assert.equal(suggest.info.description, 'عسل سدر من مناحل جبلية، عبوة زجاجية محكمة الإغلاق.', "starts from the order system's description");
  assert.ok(suggest.info.faq.some((f: any) => f.q === 'كيف أدفع؟'), "and gathers the FAQ already written on the product's pages");

  assert.equal((await admin('/product-info/prod-honey', { method: 'PUT', body: JSON.stringify({ description: 'عسل سدر يمني أصلي.', warranty: 'استرجاع خلال 7 أيام إذا العبوة مسكّرة.', faq: [{ q: 'شو حجم العبوة؟', a: 'نص كيلو.' }, { q: 'سؤال بلا جواب', a: '' }] }) })).status, 200);
  const one = await j(await admin('/product-info/prod-honey'));
  assert.deepEqual(one.info.faq, [{ q: 'شو حجم العبوة؟', a: 'نص كيلو.' }], 'a question without an answer is not kept');
  assert.equal((await j(await admin('/product-info'))).products.find((p: any) => p.id === 'prod-honey').filled, 3);

  // The product's own information wins over what an earlier version stored on a page.
  const t = await j(await admin('/assistant/test', { method: 'POST', body: JSON.stringify({ productId: 'prod-honey' }) }));
  await adminSay(t.id, 'شو حجم العبوة؟', { tools: [{ name: 'get_product_information', input: {} }] }, { text: 'نص كيلو.' });
  const result = JSON.parse(claudeCalls.at(-1).messages.at(-1).content);
  assert.equal(result.from_store_owner.description, 'عسل سدر يمني أصلي.');
  assert.equal(result.from_store_owner.warranty, 'استرجاع خلال 7 أيام إذا العبوة مسكّرة.');
  assert.ok(Array.isArray(result.offers));
});

test('abandoned carts go to the OMS after the quiet time, once; and are marked recovered when the order comes', async () => {
  const mockCarts = async () => (await j(await fetch(`${MOCK}/__mock/carts`))).carts as any[];
  const lead = (body: object) => fetch(`${BASE}/lp-api/lead/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Mobile', ...ipHdr() }, body: JSON.stringify(body) });
  const key = randomUUID();
  await lead({ key, name: 'رنا', phone: '0790555123', city: 'إربد' });
  await waitFor(async () => (await mockCarts()).some((c) => c.phone === '962790555123'));
  const cart = (await mockCarts()).find((c) => c.phone === '962790555123');
  assert.equal(cart.customerName, 'رنا');
  assert.equal(cart.city, 'إربد');
  assert.equal(cart.productId, 'prod-honey');
  assert.equal(cart.productName, 'عسل السدر الجبلي');
  assert.match(cart.landingPageUrl, new RegExp(`/lp/${slug}$`));
  assert.equal(cart.status, 'NEW');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal((await mockCarts()).find((c) => c.externalId === cart.externalId).updates, 1, 'sent once, not on every tick');
  assert.ok((await j(await admin('/leads'))).leads.find((l: any) => l.phone === '962790555123').inOms);

  // The team worked on it in the OMS; the visitor then edits: the data updates, the status stays.
  await fetch(`${MOCK}/__mock/cart-status`, { method: 'POST', body: JSON.stringify({ id: cart.externalId, status: 'CONTACTED' }) });
  await lead({ key, name: 'رنا أحمد', phone: '0790555123', city: 'إربد' });
  await waitFor(async () => (await mockCarts()).find((c) => c.externalId === cart.externalId).customerName === 'رنا أحمد');
  assert.equal((await mockCarts()).find((c) => c.externalId === cart.externalId).status, 'CONTACTED');

  // She orders after all: the OMS hears it was recovered, with the order number.
  const order = await j(await post(slug, form({ phone: '0790555123' }), key));
  await waitFor(async () => (await mockCarts()).find((c) => c.externalId === cart.externalId).status === 'RECOVERED');
  assert.equal((await mockCarts()).find((c) => c.externalId === cart.externalId).orderNumber, order.orderNumber);
  assert.ok(!(await j(await admin('/leads'))).leads.some((l: any) => l.phone === '962790555123'));
});

test('abandoned carts wait while the OMS has no door for them, then go through', async () => {
  const mockCarts = async () => (await j(await fetch(`${MOCK}/__mock/carts`))).carts as any[];
  await fetch(`${MOCK}/__mock/carts-off`, { method: 'POST', body: JSON.stringify({ off: true }) });
  try {
    await fetch(`${BASE}/lp-api/lead/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Mobile', ...ipHdr() }, body: JSON.stringify({ key: randomUUID(), name: 'وليد', phone: '0790555777', city: 'عمّان' }) });
    await waitFor(async () => { const l = (await j(await admin('/leads'))).leads.find((x: any) => x.phone === '962790555777'); return !!l?.omsError; });
    const l = (await j(await admin('/leads'))).leads.find((x: any) => x.phone === '962790555777');
    assert.equal(l.inOms, false, 'kept here, not lost, while the OMS cannot take it');
  } finally { await fetch(`${MOCK}/__mock/carts-off`, { method: 'POST', body: JSON.stringify({ off: false }) }); }
  assert.ok(!(await mockCarts()).some((c) => c.phone === '962790555777'));
});

test('store page: from an ad, «اطلب الآن» opens the assistant, which takes, places and confirms the order', async () => {
  const made = await j(await admin('/store', { method: 'POST', body: JSON.stringify({ productId: 'prod-honey' }) }));
  assert.match(made.slug, /^p-/);
  const html = await (await fetch(`${BASE}/lp/${made.slug}`)).text();
  assert.ok(html.includes('st-card') && html.includes('"st":true'), 'a product page with the chat button in place of the form');
  assert.ok(!/name="phone"/.test(html), 'no order form on a store page');

  const r = await fetch(`${BASE}/lp-api/store-chat/${made.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ offerId: 'of-h2', attr: { utm_source: 'facebook', fbclid: 'ad123', utm_content: '123', utm_campaign: '120210000000000009', utm_term: '120210000000000555', fbc: 'fb.1.1763380000000.ad123', fbp: 'fb.1.1763380000000.77', evil: 'x' } }) });
  const ch = { ...(await j(r)), orderNumber: '' };
  const v = await j(await chatGet(ch, ch.token));
  assert.match(v.messages[0].text, /عسل السدر الجبلي/);
  assert.match(v.messages[0].text, /عبوتان/, 'the offer the visitor clicked is remembered');

  const phone = `079${String(Math.floor(1e6 + Math.random() * 8e6))}`;
  // Placing before the customer has heard the price is refused.
  await say(ch, 'بدي أطلب', { tools: [{ name: 'place_order', input: { full_name: 'سامي علي', phone, city: 'عمّان', address: 'شارع المدينة 5', offer_id: 'of-h2', customer_words: 'بدي أطلب' } }] }, { text: 'تمام، شو اسمك؟' });
  assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /calculate_order_total/);
  assert.ok(claudeCalls.at(-1).messages[0].content.includes('There is NO order yet'), 'the assistant knows it is taking the order');
  assert.ok(claudeCalls.at(-1).tools.some((t: any) => t.function.name === 'place_order') && !claudeCalls.at(-1).tools.some((t: any) => t.function.name === 'request_order_confirmation'));

  await say(ch, `سامي علي، ${phone}، عمّان شارع المدينة 5`, { tools: [{ name: 'calculate_order_total', input: { offer_id: 'of-h2', city: 'عمّان' } }] }, { text: `ملخص طلبك: عبوتان، بتدفع 22 دينار عند الاستلام والتوصيل مجاني، لسامي علي ${phone} بعمّان شارع المدينة 5. هيك منثبّتلك الطلب؟` });
  const yes = await say(ch, 'إي ثبتوه', { tools: [{ name: 'place_order', input: { full_name: 'سامي علي', phone, city: 'عمّان', address: 'شارع المدينة 5', offer_id: 'of-h2', customer_words: 'إي ثبتوه' } }] }, { text: 'تم ❤️ رقم طلبك جاهز.' });
  const placed = evs(yes, 'placed')[0];
  assert.ok(placed?.orderNumber && placed.total === 22 && placed.eventId, 'the page gets what it needs for the Purchase pixel');
  assert.equal(evs(yes, 'confirmed')[0].orderNumber, placed.orderNumber, 'the clear yes to the summary confirms it too');
  const o = await mockOrder(placed.orderNumber);
  assert.equal(o.status, 'CONFIRMED');
  assert.equal(o.payload.full_name, 'سامي علي');
  assert.equal(o.payload.landingPageId, made.id);
  assert.equal(o.payload.attribution.utm_source, 'facebook');
  assert.ok(!('evil' in o.payload.attribution), 'only known attribution keys travel');
  // The ad the chat's visitor came from reaches the OMS exactly as a form order's does (contract §4).
  assert.deepEqual(o.ad, {
    adId: '123', metaCampaignId: '120210000000000009', refCode: '120210000000000555', adSourceType: 'meta', externalLandingPageId: made.id,
    fbc: 'fb.1.1763380000000.ad123', fbp: 'fb.1.1763380000000.77', clientUserAgent: 'Mozilla/5.0 (iPhone) Mobile', lpPurchaseEventId: placed.eventId,
  });

  const again = await say(ch, 'إي ثبتوه', { tools: [{ name: 'place_order', input: { full_name: 'سامي علي', phone, city: 'عمّان', address: 'شارع المدينة 5', offer_id: 'of-h2', customer_words: 'إي ثبتوه' } }] }, { text: 'طلبك مثبّت.' });
  assert.equal(evs(again, 'placed').length, 0, 'one chat, one order');

  const store = await j(await admin('/store'));
  const pg = store.pages.find((p: any) => p.id === made.id);
  assert.equal(pg.chats, 1); assert.equal(pg.orders, 1); assert.equal(pg.confirmed, 1);
  assert.equal(store.orders.find((x: any) => x.orderNumber === placed.orderNumber).state, 'CONFIRMED');
});

test('store page: with «الطلبات التي يؤكدها المساعد تصل كطلبات جديدة» on, the assistant places the order and leaves it new', async () => {
  const before = await j(await admin('/settings'));
  await admin('/settings', { method: 'PUT', body: JSON.stringify({ ...before, botConfirmsAsNew: true }) });
  try {
    const made = await j(await admin('/store', { method: 'POST', body: JSON.stringify({ productId: 'prod-honey' }) }));
    const r = await fetch(`${BASE}/lp-api/store-chat/${made.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ offerId: 'of-h2' }) });
    const ch = { ...(await j(r)), orderNumber: '' };
    const phone = `079${String(Math.floor(1e6 + Math.random() * 8e6))}`;
    await say(ch, `سامي علي، ${phone}، عمّان شارع المدينة 5`, { tools: [{ name: 'calculate_order_total', input: { offer_id: 'of-h2', city: 'عمّان' } }] }, { text: `ملخص طلبك: عبوتان، بتدفع 22 دينار عند الاستلام والتوصيل مجاني، لسامي علي ${phone} بعمّان شارع المدينة 5. هيك منثبّتلك الطلب؟` });
    const yes = await say(ch, 'إي ثبتوه', { tools: [{ name: 'place_order', input: { full_name: 'سامي علي', phone, city: 'عمّان', address: 'شارع المدينة 5', offer_id: 'of-h2', customer_words: 'إي ثبتوه' } }] }, { text: 'تم ❤️ الفريق رح يتصل فيك ليأكد.' });
    const placed = evs(yes, 'placed')[0];
    assert.ok(placed?.orderNumber, 'the order is placed as before');
    assert.equal(evs(yes, 'confirmed').length, 0, 'but not confirmed');
    assert.match(JSON.stringify(claudeCalls.at(-1).messages.at(-1)), /stays a new order/);
    const o = await mockOrder(placed.orderNumber);
    assert.notEqual(o.status, 'CONFIRMED');
    assert.equal((o.log ?? []).filter((l: string) => l.endsWith('تأكيد')).length, 0);
  } finally { await admin('/settings', { method: 'PUT', body: JSON.stringify(before) }); }
});

// ── «عندك سؤال؟»: the assistant on a landing page before any order, in the OMS inbox from its first line ──
const askChat = async (pageSlug: string, body: object = {}) => fetch(`${BASE}/lp-api/store-chat/${pageSlug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ offerId: 'of-h2', attr: { utm_source: 'facebook', fbclid: 'ad9' }, variant: 'a', ...body }) });

test('landing chat: «عندك سؤال؟» is offered before any order; every line reaches the OMS inbox; a staff reply comes back; the form order goes on in the same thread', async () => {
  const pg = await chatPage();
  const page = await fetch(`${BASE}/lp/${pg}`);
  const csp = page.headers.get('content-security-policy')!;
  assert.ok(!/script-src[^;]*unsafe/.test(csp), 'the strict script policy stays');
  const html = await page.text();
  assert.ok(html.includes('"pc":true'), 'a form page offers the assistant from the first moment, by default');
  assert.ok(/name="phone"/.test(html), 'and keeps its form');

  const r = await askChat(pg);
  assert.equal(r.status, 200);
  const ch = { ...(await j(r)), orderNumber: '' } as Chat;
  const v = await j(await chatGet(ch, ch.token));
  assert.equal(v.state, 'ACTIVE');
  assert.match(v.messages[0].text, /عندك أي سؤال عن «عسل السدر الجبلي»/);
  assert.deepEqual(v.quick, ['شو العروض؟', 'كيف التوصيل؟', 'بدي أطلب']);
  assert.equal(v.order.orderNumber, '', 'no order yet');

  const res = await say(ch, 'شو العروض؟', { tools: [{ name: 'get_product_information', input: {} }] }, { text: 'عندنا عبوة بـ12 دينار، وعبوتين بـ22 دينار والتوصيل مجاني.' });
  assert.equal(evs(res, 'bubble').at(-1).text, 'عندنا عبوة بـ12 دينار، وعبوتين بـ22 دينار والتوصيل مجاني.');
  const sys = claudeCalls.at(-1).messages[0].content as string;
  assert.ok(sys.includes('There is NO order yet') && sys.includes('opened the chat with «عندك سؤال؟» on a landing page'), 'the assistant knows the visitor came to ask, and may take the order');
  assert.ok(claudeCalls.at(-1).tools.some((t: any) => t.function.name === 'place_order'), 'the same tools as a store page');

  // The OMS inbox: the welcome, the question and the answer, with the page and the product, and no order number yet.
  await waitFor(async () => (await mockThread(ch.id))?.lines.length === 3);
  const t = await mockThread(ch.id);
  assert.deepEqual(t.lines.map((l: any) => l.role), ['bot', 'customer', 'bot']);
  assert.equal(t.lines[1].text, 'شو العروض؟');
  assert.equal(t.meta.mode, 'intake');
  assert.equal(t.meta.page.slug, pg);
  assert.equal(t.meta.page.url, `${BASE}/lp/${pg}`);
  assert.equal(t.meta.productId, 'prod-honey');
  assert.equal(t.meta.productName, 'عسل السدر الجبلي');
  assert.ok(!t.meta.orderNumber, 'no order number yet');
  assert.ok(!JSON.stringify(t).includes('get_product_information'), 'no tool call reaches the inbox');

  // The team answers from the OMS: the window's poll shows it, and the assistant stays quiet.
  await fetch(`${MOCK}/__mock/chat/reply`, { method: 'POST', body: JSON.stringify({ sessionId: ch.id, text: 'أهلين، معك ريم. العرض الأوفر العبوتين' }) });
  await waitFor(async () => (await staffPoll(ch)).messages.length === 1);
  const p = await staffPoll(ch);
  assert.equal(p.staff, true);
  assert.equal(p.messages[0].text, 'أهلين، معك ريم. العرض الأوفر العبوتين');
  const calls = claudeCalls.length;
  assert.equal(evs(await say(ch, 'تمام بدي العبوتين'), 'staff').length, 1);
  assert.equal(claudeCalls.length, calls, 'the model is not asked while the team holds it');
  await fetch(`${MOCK}/__mock/chat/resume`, { method: 'POST', body: JSON.stringify({ sessionId: ch.id }) });
  await waitFor(async () => (await staffPoll(ch)).staff === false);

  // Then the visitor orders through the form: the same conversation goes on about this order, one thread in the OMS.
  const order = await j(await post(pg, form({ chat: { id: ch.id, token: ch.token } })));
  assert.ok(order.orderNumber, JSON.stringify(order));
  assert.equal(order.chat.id, ch.id, 'the confirmation chat is the conversation from before');
  assert.equal(order.chat.token, ch.token);
  assert.equal(order.chat.open, true, 'this page has the confirmation chat on: the window opens');
  const after = await j(await chatGet(ch, ch.token));
  assert.equal(after.order.orderNumber, order.orderNumber);
  assert.ok(after.messages.some((m: any) => m.text === 'أهلين، معك ريم. العرض الأوفر العبوتين'), 'what was said before is still there');
  assert.match(after.messages.at(-1).text, new RegExp(`وصلني طلبك رقم ${order.orderNumber}`));
  await waitFor(async () => (await mockThread(ch.id))?.meta.orderNumber === order.orderNumber);
  const t2 = await mockThread(ch.id);
  assert.equal(t2.meta.mode, 'confirm');
  assert.equal(t2.meta.customerName, 'أحمد علي', 'the order’s customer goes with the thread');
  const all = (await j(await fetch(`${MOCK}/__mock/chat`))).threads as any[];
  assert.equal(all.filter((x) => x.meta.orderNumber === order.orderNumber).length, 1, 'one thread for the order, not a second confirmation chat');

  // The review that follows is the confirmation chat's, on the real order.
  const rv = await say(ch, 'يلا نراجع الطلب', ...review);
  assert.ok(!claudeCalls.at(-1).messages[0].content.includes('There is NO order yet'));
  assert.ok(claudeCalls.at(-1).tools.some((x: any) => x.function.name === 'request_order_confirmation'));
  assert.equal(evs(rv, 'bubble').at(-1).text, 'تمام، عندك عبوتان والإجمالي 22 دينار مع التوصيل لعمّان. هيك صحيح؟');
});

test('landing chat: without the confirmation chat the form order still joins the thread, quietly; another page’s chat is never taken over', async () => {
  // `slug`: a form page with the confirmation chat off, and «محادثة سارة قبل الطلب» on by default.
  const r = await askChat(slug);
  assert.equal(r.status, 200);
  const ch = { ...(await j(r)), orderNumber: '' } as Chat;
  const order = await j(await post(slug, form({ chat: { id: ch.id, token: ch.token } })));
  assert.equal(order.chat.id, ch.id);
  assert.equal(order.chat.open, false, 'the window does not open by itself');
  const v = await j(await chatGet(ch, ch.token));
  assert.match(v.messages.at(-1).text, /فريقنا رح يتواصل معك لتأكيده/);
  await waitFor(async () => (await mockThread(ch.id))?.meta.orderNumber === order.orderNumber);

  // A conversation from another page, or a wrong token, leaves the order exactly as before.
  const other = { ...(await j(await askChat(slug))), orderNumber: '' } as Chat;
  const plain = await j(await post(slug, form({ chat: { id: other.id, token: 'x'.repeat(64) } })));
  assert.ok(plain.orderNumber && !plain.chat, 'a guessed token reaches nothing');
  const elsewhere = await j(await post(await chatPage(), form({ chat: { id: other.id, token: other.token } })));
  assert.ok(elsewhere.chat && elsewhere.chat.id !== other.id, 'another page’s conversation is not moved; its own confirmation chat opens');
  assert.equal((await j(await chatGet(other, other.token))).order.orderNumber, '', 'and the other stays as it was');
  // Junk in the field never refuses an order.
  assert.ok((await j(await post(slug, form({ chat: 'nonsense' })))).orderNumber);
});

// 21/11 (owner): a visitor who typed a name and phone in the form, then ordered with the assistant, kept an open cart —
// it reached the OMS's «السلات المهجورة» beside his own order. An order from the chat closes the cart as the form's does.
test('landing chat: an order placed in the chat closes the visitor’s abandoned cart, as a form order does', async () => {
  const mockCarts = async () => (await j(await fetch(`${MOCK}/__mock/carts`))).carts as any[];
  const pg = await chatPage();
  const phone = `079${String(Math.floor(1e6 + Math.random() * 8e6))}`;
  const intl = `962${phone.slice(1)}`;
  // The visitor types in the form first: a cart, sent to the OMS after the quiet time.
  await fetch(`${BASE}/lp-api/lead/${pg}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Mobile', ...ipHdr() }, body: JSON.stringify({ key: randomUUID(), name: 'عادل', phone, city: 'عمّان' }) });
  await waitFor(async () => (await mockCarts()).some((c) => c.phone === intl));
  const cart = (await mockCarts()).find((c) => c.phone === intl);

  // Then orders in the chat.
  const ch = { ...(await j(await askChat(pg))), orderNumber: '' } as Chat;
  await say(ch, `عادل شهاب، ${phone}، عمّان شارع المدينة 5`, { tools: [{ name: 'calculate_order_total', input: { offer_id: 'of-h2', city: 'عمّان' } }] }, { text: `ملخص طلبك: عبوتان، بتدفع 22 دينار عند الاستلام، لعادل شهاب ${phone} بعمّان شارع المدينة 5. هيك منثبّتلك الطلب؟` });
  const yes = await say(ch, 'إي ثبتوه', { tools: [{ name: 'place_order', input: { full_name: 'عادل شهاب', phone, city: 'عمّان', address: 'شارع المدينة 5', offer_id: 'of-h2', customer_words: 'إي ثبتوه' } }] }, { text: 'تم ❤️' });
  const placed = evs(yes, 'placed')[0];
  assert.ok(placed?.orderNumber, 'the chat placed the order');

  // The OMS hears the cart was recovered, with the chat's order number; Pages no longer lists it as a lead.
  await waitFor(async () => (await mockCarts()).find((c) => c.externalId === cart.externalId).status === 'RECOVERED');
  assert.equal((await mockCarts()).find((c) => c.externalId === cart.externalId).orderNumber, placed.orderNumber);
  assert.ok(!(await j(await admin('/leads'))).leads.some((l: any) => l.phone === intl));
});

test('landing chat: switched off in the page editor, nothing renders and the door refuses', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل بلا سارة', slug: 'honey-no-ask', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  assert.equal(d.content.sections.find((s: any) => s.type === 'form').preChat, true, 'a new page has it on');
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, preChat: false } : s));
  assert.equal((await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  const html = await (await fetch(`${BASE}/lp/${c.slug}`)).text();
  assert.ok(!html.includes('"pc":true'), 'no button');
  assert.equal((await askChat(c.slug)).status, 404, 'and no conversation through the door either');
  assert.ok((await j(await post(c.slug, form()))).orderNumber, 'the form works as before');
});

test('a page can ask for «العنوان» alone: no city list, and a city the address names still goes along', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل بالعنوان', slug: 'honey-address', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  const d = await j(await admin(`/pages/${c.id}`));
  d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, cityField: 'address' } : s));
  assert.equal((await admin(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  const html = await (await fetch(`${BASE}/lp/${c.slug}`)).text();
  assert.ok(html.includes('data-addr-only') && !html.includes('id="f-city"') && !html.includes('name="city"') && html.includes('<textarea id="f-address"'), 'one address box, no city list');

  const named = await j(await post(c.slug, form({ city: '', address: 'اربد، شارع الجامعة قرب الدوار' })));
  assert.equal((await mockOrder(named.orderNumber)).payload.city, 'إربد', 'the city the address names, written as the OMS writes it');
  const bare = await post(c.slug, form({ city: '', address: 'طبربور، قرب المسجد الكبير' }));
  assert.equal(bare.status, 200);
  assert.equal((await mockOrder((await j(bare)).orderNumber)).payload.city, '', 'no city named: the OMS takes it without one');

  const r = await post(slug, form({ city: '' }));
  assert.equal(r.status, 400, 'a page with the city list still needs a city');
  assert.ok((await j(r)).fieldErrors.city);
});

// Contract §4: the ad an order came from travels with it, and the OMS maps it (the mock maps it the way the real door does).
const AD_ATTR = { utm_source: 'facebook', utm_campaign: '120210000000000009', utm_content: '123', utm_term: '120210000000000555', fbclid: 'IwAR1', fbc: 'fb.1.1763380000000.IwAR1', fbp: 'fb.1.1763380000000.42' };

test('the ad an order came from reaches the OMS: ad, campaign, ad set, Meta cookies, browser and the Purchase event id', async () => {
  const o = await j(await post(slug, form({ attr: AD_ATTR })));
  assert.match(o.eventId, /^ev-/, 'the event id is chosen before the push');
  const sent = await mockOrder(o.orderNumber);
  assert.deepEqual(sent.ad, {
    adId: '123', metaCampaignId: '120210000000000009', refCode: '120210000000000555', adSourceType: 'meta', externalLandingPageId: pageId,
    fbc: AD_ATTR.fbc, fbp: AD_ATTR.fbp, clientUserAgent: 'Mozilla/5.0 (iPhone) Mobile', lpPurchaseEventId: o.eventId,
  });
  assert.equal(sent.payload.campaign, undefined, 'the OMS campaign short code is still only the page link’s ?c=');
  // The OMS is told the very id the Purchase conversion carries, and that event names the order.
  await waitFor(async () => graphCalls.some((c) => c.url.startsWith('/123456789012345/events') && c.body.data?.[0].event_id === o.eventId));
  const capi = graphCalls.find((c) => c.url.startsWith('/123456789012345/events') && c.body.data?.[0].event_id === o.eventId)!;
  assert.equal(capi.body.data[0].event_name, 'Purchase');
  assert.equal(capi.body.data[0].custom_data.order_id, o.orderNumber);
  assert.equal(capi.body.data[0].user_data.fbc, AD_ATTR.fbc);

  const g = await j(await post(slug, form({ attr: { utm_source: 'google', utm_campaign: 'spring', utm_content: 'banner-2' } })));
  assert.deepEqual((await mockOrder(g.orderNumber)).ad, {
    adId: 'banner-2', metaCampaignId: 'spring', refCode: null, adSourceType: null, externalLandingPageId: pageId,
    fbc: null, fbp: null, clientUserAgent: 'Mozilla/5.0 (iPhone) Mobile', lpPurchaseEventId: g.eventId,
  }, 'not from Meta: no source type, the utm values still kept');
});

test('an order that waited in the outbox carries the same ad and the same event id when it finally goes', async () => {
  const count = (await mockOrders()).length;
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: true }) });
  const r = await post(slug, form({ attr: AD_ATTR }));
  assert.equal(r.status, 202);
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: false }) });
  await waitFor(async () => (await mockOrders()).length === count + 1);
  const sent = (await mockOrders()).at(-1);
  assert.equal(sent.ad.adId, '123'); assert.equal(sent.ad.adSourceType, 'meta'); assert.equal(sent.ad.fbc, AD_ATTR.fbc);
  assert.match(sent.ad.lpPurchaseEventId, /^ev-/);
  await waitFor(async () => graphCalls.some((c) => c.url.startsWith('/123456789012345/events') && c.body.data?.[0].event_id === sent.ad.lpPurchaseEventId));
  const capi = graphCalls.find((c) => c.url.startsWith('/123456789012345/events') && c.body.data?.[0].event_id === sent.ad.lpPurchaseEventId)!;
  assert.equal(capi.body.data[0].custom_data.order_id, sent.orderNumber, 'the conversion sent after the outbox uses the id the OMS was told');
});

test('backfill list: the owner gets the recent orders’ ad ids, with no customer detail', async () => {
  const o = await j(await post(slug, form({ full_name: 'سليم الحسن', phone: '0791112233', attr: AD_ATTR })));
  const { days, orders } = await j(await admin('/orders/attribution'));
  assert.equal(days, 7);
  const row = orders.find((x: any) => x.orderNumber === o.orderNumber);
  assert.deepEqual(row, { orderNumber: o.orderNumber, createdAt: row.createdAt, page: slug, adSourceType: 'meta', adId: '123', metaCampaignId: '120210000000000009', adsetId: '120210000000000555', campaignCode: '', hasFbc: true, hasFbp: true, hasUserAgent: true, eventId: o.eventId });
  const csv = await admin('/orders/attribution?format=csv');
  assert.match(csv.headers.get('content-type')!, /text\/csv/);
  const text = await csv.text();
  assert.ok(text.startsWith('orderNumber,createdAt,page,adSourceType,adId,metaCampaignId,adsetId,campaignCode,hasFbc,hasFbp,hasUserAgent,eventId'));
  assert.ok(text.includes(o.orderNumber));
  for (const secret of ['سليم', '0791112233', '791112233', 'شارع المدينة', AD_ATTR.fbc, AD_ATTR.fbp, 'iPhone']) assert.ok(!text.includes(secret) && !JSON.stringify(orders).includes(secret), secret);
  // The owner's list, not a publisher's.
  const email = `pub-${randomUUID().slice(0, 6)}@x.co`;
  assert.equal((await admin('/users', { method: 'POST', body: JSON.stringify({ email, password: 'password-1234', role: 'publisher' }) })).status, 200);
  const pub = (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ email, password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
  assert.equal((await fetch(`${BASE}/admin-api/orders/attribution`, { headers: { cookie: pub } })).status, 403);
});

// ── the model's key from «الإعدادات» ──
test('AI key: write-only, owner-only, wins over the environment, and deleting it falls back to the environment', async () => {
  const view = await j(await admin('/settings/ai-key'));
  assert.deepEqual(view, { set: false, source: 'env', envSet: true });
  for (const who of ['publisher@x.co', 'editor@x.co']) {
    const r = await fetch(`${BASE}/admin-api/settings/ai-key`, { method: 'PUT', headers: { cookie: await loginAs(who), 'content-type': 'application/json' }, body: JSON.stringify({ key: DB_AI_KEY }) });
    assert.equal(r.status, 403, `${who} cannot set it`);
  }
  assert.equal((await admin('/settings/ai-key', { method: 'PUT', body: JSON.stringify({ key: 'short' }) })).status, 400);
  assert.equal((await admin('/settings/ai-key', { method: 'PUT', body: JSON.stringify({ key: 'has a space inside' }) })).status, 400);
  // «اختبر» on a key typed but not saved: a refusal never carries the key back, even when the server quoted it.
  const wrong = 'zk-wrong-key-typed-by-mistake-123';
  const bad = await j(await admin('/settings/ai-key/test', { method: 'POST', body: JSON.stringify({ key: wrong }) }));
  assert.equal(bad.ok, false);
  assert.ok(!JSON.stringify(bad).includes(wrong) && !JSON.stringify(bad).includes('mistake'), JSON.stringify(bad));
  const good = await j(await admin('/settings/ai-key/test', { method: 'POST', body: JSON.stringify({ key: DB_AI_KEY }) }));
  assert.equal(good.ok, true);
  assert.equal((await j(await admin('/settings/ai-key'))).set, false, 'testing saves nothing');

  const saved = await admin('/settings/ai-key', { method: 'PUT', body: JSON.stringify({ key: `  ${DB_AI_KEY}  ` }) });
  assert.equal(saved.status, 200);
  const savedView = await j(saved);
  assert.deepEqual(savedView, { set: true, source: 'settings', envSet: true });
  const reads = [savedView, await j(await admin('/settings/ai-key')), await j(await admin('/settings')), await j(await admin('/assistant'))];
  for (const r of reads) assert.ok(!JSON.stringify(r).includes(DB_AI_KEY) && !JSON.stringify(r).includes(DB_AI_KEY.slice(-4)), 'the key never comes back, not even its last characters');
  assert.equal(reads[3].status.keySource, 'settings');
  assert.equal(reads[3].status.configured, true);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'zaki-pages.db'));
  db.exec('PRAGMA busy_timeout=5000');
  const stored = db.prepare(`SELECT value FROM app_secrets WHERE name='ai_api_key'`).get() as { value: string };
  const audits = JSON.stringify(db.prepare(`SELECT * FROM audit_log WHERE action='settings.ai_key'`).all());
  db.close();
  assert.match(stored.value, /^v1:/, 'kept encrypted');
  assert.ok(!stored.value.includes(DB_AI_KEY));
  assert.ok(audits.includes('settings.ai_key') && !audits.includes(DB_AI_KEY), 'the audit says it changed, not what it is');

  // The saved key wins: the chat's requests carry it.
  const ch = await newChat();
  await say(ch, 'مرحبا', { text: 'أهلين' });
  assert.equal(claudeCalls.at(-1)._key, DB_AI_KEY);
  assert.equal(topicCalls.at(-1)._key, DB_AI_KEY, 'the topic label too');
  const ping = await j(await admin('/assistant/ping', { method: 'POST' }));
  assert.equal(ping.ok, true);

  // Deleted: back to the environment's key.
  assert.deepEqual(await j(await admin('/settings/ai-key', { method: 'DELETE' })), { set: false, source: 'env', envSet: true });
  assert.equal((await j(await admin('/assistant'))).status.keySource, 'env');
  await say(ch, 'وين صار طلبي؟', { text: 'عم نجهزه.' });
  assert.equal(claudeCalls.at(-1)._key, 'zk-test-key-never-leaves-the-server');
  assert.equal((await fetch(`${BASE}/admin-api/settings/ai-key`, { method: 'DELETE', headers: { cookie: await loginAs('publisher@x.co') } })).status, 403);
});

test('AI key: with no key in the environment, the chat stays off until the owner saves one, then runs on it', async () => {
  const PORT2 = 4911, BASE2 = `http://localhost:${PORT2}`;
  const dir2 = mkdtempSync(join(tmpdir(), 'zp2-'));
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], { env: { ...env, PORT: String(PORT2), PUBLIC_BASE_URL: BASE2, DATA_DIR: dir2, AI_API_KEY: '' }, stdio: 'inherit' });
  procs.push(p);
  try {
    await waitFor(async () => (await fetch(`${BASE2}/health`)).ok, 15000);
    const login = await fetch(`${BASE2}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) });
    const ck = login.headers.get('set-cookie')!.split(';')[0];
    const adm = (path: string, init: RequestInit = {}) => fetch(`${BASE2}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie: ck } });
    assert.deepEqual(await j(await adm('/settings/ai-key')), { set: false, source: 'none', envSet: false });
    assert.equal((await j(await adm('/assistant'))).status.configured, false);
    const c = await j(await adm('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل', slug: 'honey-key', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
    const d = await j(await adm(`/pages/${c.id}`));
    d.content.sections = d.content.sections.map((s: any) => (s.type === 'form' ? { ...s, aiChat: true } : s));
    assert.equal((await adm(`/pages/${c.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
    assert.equal((await adm(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
    const order = (body: object) => fetch(`${BASE2}/lp-api/order/${c.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify(body) });
    const before = await j(await order(form()));
    assert.ok(before.orderNumber && !before.chat, 'no key: the order goes through, with no chat');
    assert.equal((await adm('/settings/ai-key', { method: 'PUT', body: JSON.stringify({ key: DB_AI_KEY }) })).status, 200);
    assert.equal((await j(await adm('/assistant'))).status.keySource, 'settings');
    const after = await j(await order(form()));
    assert.ok(after.chat?.id, 'with the saved key the chat opens');
    claudeScript.length = 0; claudeScript.push({ text: 'أهلين فيك' });
    const r = await fetch(`${BASE2}/lp-api/chat/${after.chat.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-token': after.chat.token, ...ipHdr() }, body: JSON.stringify({ text: 'مرحبا', cid: randomUUID() }) });
    assert.match(await r.text(), /أهلين فيك/);
    assert.equal(claudeCalls.at(-1)._key, DB_AI_KEY);
  } finally { p.kill(); }
});

// ── the ad a visit came from: the zp_attr cookie and the order's attribution (contracts/pages-mediabuyer.v1.json) ──
const authLog = async () => (await j(await fetch(`${MOCK}/__mock/auth-log`))).log as string[];
let attrSlug = '';
const TAGS = '?utm_source=fb&utm_medium=Facebook_Mobile_Feed&utm_campaign=120210000000000009&utm_term=120210000000000005&utm_content=120211000000000001&ad_name=CR00147_TRF01_hook2&fbclid=IwAR0example';

test('ad attribution: a tagged visit keeps the ad in a cookie for ATTRIBUTION_COOKIE_DAYS; a later untagged visit still orders with it', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل', slug: 'honey-attr', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  attrSlug = c.slug;
  // The visit from the ad: the page tells the island how many days to keep it (ATTRIBUTION_COOKIE_DAYS=5 here).
  const landing = `${BASE}/lp/${attrSlug}${TAGS}`;
  const html = await (await fetch(landing)).text();
  const cfg = JSON.parse(/<script type="application\/json" id="lp-cfg">([\s\S]*?)<\/script>/.exec(html)![1]);
  assert.equal(cfg.ad, 5);
  // The island's own code (src/shared/attribution.ts, bundled into the page script) on that visit:
  const first = captureAttribution(new URL(landing).search, {}, { url: landing, referrer: 'https://m.facebook.com/', now: Date.now() });
  const line = attrCookie(first.attr, cfg.ad, new URL(landing).protocol === 'https:');
  assert.match(line, /^zp_attr=[^;]+; Max-Age=432000; Path=\/; SameSite=Lax$/, 'five days, the whole host, Lax; Secure only on https');

  // Days later the visitor comes back with no tags in the link: the cookie still names the ad.
  const later = captureAttribution('', readAttrCookie(line.split(';')[0]), { url: `${BASE}/lp/${attrSlug}`, referrer: '', now: Date.now() + 3 * 864e5 });
  assert.equal(later.fresh, false, 'an untagged visit does not rewrite the cookie');
  const r = await post(attrSlug, form({ attr: { ...later.attr, fbp: 'fb.1.1762200000000.1234567890' } }));
  assert.equal(r.status, 200);
  const o = await j(r);
  const sent = (await mockOrders()).find((x) => x.orderNumber === o.orderNumber);
  const a = sent.payload.attribution;
  assert.deepEqual(contractView(a), {
    method: 'url_tags', ad_id: '120211000000000001', adset_id: '120210000000000005', campaign_id: '120210000000000009', ad_name: 'CR00147_TRF01_hook2',
    utm_source: 'fb', utm_medium: 'Facebook_Mobile_Feed', fbclid: 'IwAR0example', fbc: first.attr.fbc, fbp: 'fb.1.1762200000000.1234567890', landing_url: `${BASE}/lp/${attrSlug}`,
  });
  // The keys the OMS branch reads today still go, unchanged, and it maps them as before.
  assert.equal(a.utm_content, '120211000000000001'); assert.equal(a.utm_term, '120210000000000005'); assert.equal(a.utm_campaign, '120210000000000009');
  assert.equal(sent.ad.adId, '120211000000000001'); assert.equal(sent.ad.adSourceType, 'meta');
  assert.match(sent.payload.event_id, /^ev-/); assert.ok(sent.payload.client_user_agent);
  for (const k of ['full_name', 'phone', 'address', 'city', 'name']) assert.ok(!(k in a), `no ${k} in attribution`);
  if (process.env.ZP_ATTR_SAMPLE) writeFileSync(process.env.ZP_ATTR_SAMPLE, `${JSON.stringify({ attribution: a }, null, 2)}\n`);
});

test('ad attribution: no attribution, or broken and oversized values, never stop an order; the bad values are dropped', async () => {
  const sentFor = async (r: Response) => { assert.equal(r.status, 200); const o = await j(r); return (await mockOrders()).find((x) => x.orderNumber === o.orderNumber).payload.attribution; };
  const { attr: _drop, ...noAttr } = form();
  assert.deepEqual(await sentFor(await post(attrSlug, noAttr)), { landing_url: `${BASE}/lp/${attrSlug}` }, 'nothing to tell: the page address alone');
  for (const junk of ['nonsense', [1, 2], 42, null]) await sentFor(await post(attrSlug, form({ attr: junk })));
  // Values the old schema refused with a 400 (one over 300 characters) or the contract would refuse.
  const a = await sentFor(await post(attrSlug, form({ attr: {
    utm_source: 'x'.repeat(41), utm_medium: 'z'.repeat(400), fbclid: 'y'.repeat(250), utm_content: 'abc', utm_term: '9'.repeat(30), ad_name: 'bad\u0007name', fbc: 'bogus', fbp: 'fb.1.2', ['k'.repeat(60)]: 'v',
  } })));
  for (const k of ['utm_source', 'utm_medium', 'fbclid', 'ad_id', 'adset_id', 'ad_name', 'fbc', 'fbp', 'method']) assert.equal(a[k], undefined, k);
  assert.equal(a.utm_content, 'abc', 'still sent under the older key, just not as an ad id');
});

test('ad attribution: an abandoned cart carries the same object, so a recovered cart keeps its ad', async () => {
  const mockCarts = async () => (await j(await fetch(`${MOCK}/__mock/carts`))).carts as any[];
  const tagged = captureAttribution(TAGS, {}, { url: `${BASE}/lp/${attrSlug}`, referrer: '', now: Date.now() }).attr;
  await fetch(`${BASE}/lp-api/lead/${attrSlug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Mobile', ...ipHdr() }, body: JSON.stringify({ key: randomUUID(), name: 'سلمى', phone: '0790555888', city: 'عمّان', attr: tagged }) });
  await waitFor(async () => (await mockCarts()).some((c) => c.phone === '962790555888'));
  const cart = (await mockCarts()).find((c) => c.phone === '962790555888');
  assert.equal(cart.attribution.method, 'url_tags');
  assert.equal(cart.attribution.ad_id, '120211000000000001');
  assert.equal(cart.attribution.ad_name, 'CR00147_TRF01_hook2');
  assert.equal(cart.attribution.landing_url, `${BASE}/lp/${attrSlug}`);
  assert.ok(!JSON.stringify(cart.attribution).includes('790555888') && !JSON.stringify(cart.attribution).includes('سلمى'), 'no customer data in it');
  // A cart from a page with no tags still goes, with the page address alone.
  await fetch(`${BASE}/lp-api/lead/${attrSlug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Mobile', ...ipHdr() }, body: JSON.stringify({ key: randomUUID(), name: 'هبة', phone: '0790555889', city: 'عمّان', attr: 'junk' }) });
  await waitFor(async () => (await mockCarts()).some((c) => c.phone === '962790555889'));
  assert.deepEqual((await mockCarts()).find((c) => c.phone === '962790555889').attribution, { landing_url: `${BASE}/lp/${attrSlug}` });
});

// ── the OMS system token in «الإعدادات» ──
test('OMS token: write-only, encrypted, owner-only; it wins over the environment, and deleting it falls back to the environment', async () => {
  const SYS = `zk1_${randomBytes(32).toString('base64url')}`;
  await fetch(`${MOCK}/__mock/tokens`, { method: 'POST', body: JSON.stringify({ add: SYS }) });
  assert.deepEqual(await j(await admin('/settings/oms-token')), { set: false, source: 'env', envSet: true });
  for (const who of ['publisher@x.co', 'editor@x.co']) {
    const ck = await loginAs(who);
    for (const [method, path] of [['GET', ''], ['PUT', ''], ['DELETE', ''], ['POST', '/test']]) {
      const r = await fetch(`${BASE}/admin-api/settings/oms-token${path}`, { method, headers: { cookie: ck, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify({ token: SYS }) });
      assert.equal(r.status, 403, `${who} ${method} ${path}`);
    }
  }
  assert.equal((await admin('/settings/oms-token', { method: 'PUT', body: JSON.stringify({ token: 'short' }) })).status, 400);
  assert.equal((await admin('/settings/oms-token', { method: 'PUT', body: JSON.stringify({ token: 'zk1_has a space inside it' }) })).status, 400);

  // «اختبر الربط» before saving: a wrong token says it expired or was revoked, and never echoes it.
  const wrong = `zk1_${randomBytes(32).toString('base64url')}`;
  const bad = await j(await admin('/settings/oms-token/test', { method: 'POST', body: JSON.stringify({ token: wrong }) }));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /انتهى أو انسحب/);
  assert.ok(!JSON.stringify(bad).includes(wrong) && !JSON.stringify(bad).includes(wrong.slice(-8)), JSON.stringify(bad));
  assert.equal((await j(await admin('/settings/oms-token/test', { method: 'POST', body: JSON.stringify({ token: SYS }) }))).ok, true);
  assert.equal((await j(await admin('/settings/oms-token'))).set, false, 'testing saves nothing');

  const saved = await admin('/settings/oms-token', { method: 'PUT', body: JSON.stringify({ token: `  ${SYS}  ` }) });
  assert.equal(saved.status, 200);
  const view = await j(saved);
  assert.deepEqual(view, { set: true, source: 'settings', envSet: true, last4: SYS.slice(-4) }, '«محفوظ ✓ · آخر 4 خانات»');
  for (const r of [view, await j(await admin('/settings/oms-token')), await j(await admin('/settings'))]) {
    assert.ok(!JSON.stringify(r).includes(SYS) && !JSON.stringify(r).includes(SYS.slice(0, 12)) && !JSON.stringify(r).includes(SYS.slice(-8)), 'never the token, only its last 4');
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'zaki-pages.db'));
  db.exec('PRAGMA busy_timeout=5000');
  const stored = db.prepare(`SELECT value FROM app_secrets WHERE name='oms_api_token:SY'`).get() as { value: string };
  const audits = JSON.stringify(db.prepare(`SELECT * FROM audit_log WHERE action='settings.oms_token'`).all());
  const errors = JSON.stringify(db.prepare(`SELECT last_error FROM orders WHERE last_error IS NOT NULL`).all());
  db.close();
  assert.match(stored.value, /^v1:/, 'kept encrypted (AES-256-GCM)');
  assert.ok(!stored.value.includes(SYS) && !stored.value.includes(SYS.slice(4, 20)));
  assert.ok(audits.includes('settings.oms_token') && !audits.includes(SYS), 'the audit says it changed, not what it is');
  assert.ok(!errors.includes(SYS));

  // The saved token wins: every call to the OMS carries it.
  const mark = (await authLog()).length;
  const o = await j(await post(attrSlug, form()));
  assert.ok(o.orderNumber);
  const used = (await authLog()).slice(mark);
  assert.ok(used.includes(SYS.slice(-6)) && !used.includes('env'), used.join(','));
  assert.equal((await j(await admin('/settings/oms-token/test', { method: 'POST', body: '{}' }))).ok, true, 'the token in use');

  // Revoked on the OMS: «اختبر الربط» says so; an order waits in the queue instead of failing the visitor.
  await fetch(`${MOCK}/__mock/tokens`, { method: 'POST', body: JSON.stringify({ revoke: SYS }) });
  const gone = await j(await admin('/settings/oms-token/test', { method: 'POST', body: '{}' }));
  assert.equal(gone.ok, false); assert.match(gone.error, /انتهى أو انسحب/); assert.ok(!JSON.stringify(gone).includes(SYS.slice(-8)));
  const count = (await mockOrders()).length;
  const waiting = await post(attrSlug, form());
  assert.equal(waiting.status, 202, 'queued, not refused');

  // Deleted: back to the environment's key, and the waiting order goes through on it.
  assert.deepEqual(await j(await admin('/settings/oms-token', { method: 'DELETE' })), { set: false, source: 'env', envSet: true });
  await waitFor(async () => (await mockOrders()).length === count + 1, 15000);
  const mark2 = (await authLog()).length;
  assert.ok((await j(await post(attrSlug, form()))).orderNumber);
  assert.ok((await authLog()).slice(mark2).every((x) => x === 'env'));
});

test('OMS token: with no key in the environment the app still starts, and runs on the token pasted in «الإعدادات»', async () => {
  const PORT3 = 4912, BASE3 = `http://localhost:${PORT3}`;
  const SYS = `zk1_${randomBytes(32).toString('base64url')}`;
  await fetch(`${MOCK}/__mock/tokens`, { method: 'POST', body: JSON.stringify({ add: SYS }) });
  const dir3 = mkdtempSync(join(tmpdir(), 'zp3-'));
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], { env: { ...env, PORT: String(PORT3), PUBLIC_BASE_URL: BASE3, DATA_DIR: dir3, OMS_API_KEY: '', OMS_BASE_URL: '', OMS_API_BASE: MOCK }, stdio: 'inherit' });
  procs.push(p);
  try {
    await waitFor(async () => (await fetch(`${BASE3}/health`)).ok, 15000);
    const login = await fetch(`${BASE3}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) });
    const ck = login.headers.get('set-cookie')!.split(';')[0];
    const adm = (path: string, init: RequestInit = {}) => fetch(`${BASE3}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie: ck } });
    assert.deepEqual(await j(await adm('/settings/oms-token')), { set: false, source: 'none', envSet: false });
    assert.notEqual((await adm('/products')).status, 200, 'no token: the OMS refuses');
    assert.equal((await adm('/settings/oms-token', { method: 'PUT', body: JSON.stringify({ token: SYS }) })).status, 200);
    const r = await adm('/products');
    assert.equal(r.status, 200);
    assert.ok((await j(r)).products.length > 0, 'OMS_API_BASE reached, with the saved token');
  } finally { p.kill(); }
});

// ── CAPI check: delivery log, warnings, test event, daily counts; funnel custom events ──
let capiPage = { id: '', slug: '' }, capiPx = '', firstEventId = '';
const META_PX = '987654321098765';
const pxLog = async (id = capiPx) => (await j(await admin(`/pixels/${id}/log?limit=200`))).sends as any[];
const pxDaily = async (id = capiPx) => (await j(await admin(`/pixels/${id}/daily?days=2`))).days.at(-1) as any;
const metaPurchases = (eventId: string) => graphCalls.filter((c) => c.url.startsWith(`/${META_PX}/`) && c.body.data?.[0]?.event_id === eventId);

test('CAPI log: every Purchase send is logged with Meta\'s answer; a failed send is retried and Meta counts one', async () => {
  const pg = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'فحص البكسل', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  await admin(`/pages/${pg.id}/publish`, { method: 'POST' });
  capiPage = { id: pg.id, slug: pg.slug };
  const px = await j(await admin('/pixels', { method: 'POST', body: JSON.stringify({ platform: 'META', pixelId: META_PX, name: 'عالمي' }) }));
  capiPx = px.id;
  await admin(`/pixels/${px.id}`, { method: 'PATCH', body: JSON.stringify({ capiToken: 'EAAG-capi-check-token-1234567890', pageIds: [pg.id] }) });
  // Meta is briefly unavailable for the first try of this pixel's next Purchase.
  graphReplies.push({ once: true, status: 500, body: { error: { message: 'Service temporarily unavailable', type: 'OAuthException', code: 2, fbtrace_id: 'TRX-500' } }, match: (u, b) => u.startsWith(`/${META_PX}/`) && b.data?.[0]?.event_name === 'Purchase' });
  const o = await j(await post(pg.slug, form()));
  assert.match(o.eventId, /^ev-/);
  firstEventId = o.eventId;
  await waitFor(async () => (await pxLog()).some((s) => s.eventId === o.eventId && s.ok), 12000);
  const rows = (await pxLog()).filter((s) => s.eventId === o.eventId);
  assert.equal(rows.length, 2);
  const [okRow, failRow] = rows; // newest first
  assert.deepEqual([okRow.ok, okRow.eventsReceived, okRow.orderNumber, okRow.eventName], [true, 1, o.orderNumber, 'Purchase']);
  assert.match(okRow.fbtraceId, /^FT\d+$/);
  assert.deepEqual([failRow.ok, failRow.httpStatus, failRow.errorCode, failRow.fbtraceId], [false, 500, 2, 'TRX-500']);
  assert.ok(!JSON.stringify(rows).includes('EAAG-capi-check-token'));
  // The browser fires the same event id (the order answer) and the server used it: Meta merges them into one.
  const calls = metaPurchases(o.eventId);
  assert.equal(calls.length, 2);
  for (const c of calls) {
    const d = c.body.data[0];
    assert.equal(d.event_id, o.eventId); assert.equal(d.action_source, 'website'); assert.equal(d.custom_data.currency, 'JOD');
    assert.equal(d.custom_data.value, o.total); assert.deepEqual(d.custom_data.content_ids, ['prod-honey']);
    assert.equal(d.user_data.fbc.split('.').at(-1), 'abc'); // from the ad click's fbclid
    assert.ok(d.user_data.client_user_agent);
    assert.match(d.event_source_url, new RegExp(`/lp/${pg.slug}$`));
  }
  // No warning once the retry got through; the day counts one order, one accepted, none missing.
  assert.deepEqual((await j(await admin('/pixels/health'))).pixels.find((p: any) => p.id === capiPx).warnings, []);
  const today = await pxDaily();
  assert.deepEqual([today.orders, today.serverAccepted, today.serverFailed], [1, 1, 0]);
});

test('CAPI: an order that waited out an OMS outage is sent to Meta once, with the id the OMS was told', async () => {
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: true }) });
  try {
    const r = await post(capiPage.slug, form());
    assert.equal(r.status, 202);
  } finally { await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: false }) }); }
  let mo: any;
  await waitFor(async () => { mo = (await mockOrders()).find((x) => x.payload.landingPageId === capiPage.id && x.payload.event_id !== firstEventId); return !!mo; }, 12000);
  const eventId = mo.payload.event_id;
  await waitFor(async () => (await pxLog()).some((s) => s.eventId === eventId && s.ok), 12000);
  await new Promise((r) => setTimeout(r, 1500)); // several more job ticks: the outbox and the conversions both drain again
  assert.equal(metaPurchases(eventId).length, 1);
  assert.equal((await pxLog()).filter((s) => s.eventId === eventId && s.ok).length, 1);
  assert.equal((await pxDaily()).serverAccepted, 2);
});

test('browser Purchase beacon: counted once per pixel per order, blocked apart, unknown ids ignored', async () => {
  const o = await j(await post(capiPage.slug, form()));
  const send = (body: object) => fetch(`${BASE}/lp-api/e`, { method: 'POST', headers: { 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ p: capiPage.id, v: 'a', t: 'px', ...body }) });
  const before = await pxDaily();
  await send({ e: o.eventId, x: [META_PX], k: [] });
  await send({ e: o.eventId, x: [META_PX], k: [] }); // a repeat
  await send({ e: 'ev-00000000-0000-0000-0000-000000000000', x: [META_PX], k: [] }); // no such order
  const o2 = await j(await post(capiPage.slug, form()));
  await send({ e: o2.eventId, x: [], k: [META_PX] }); // Meta's library never loaded on that phone
  const after = await pxDaily();
  assert.equal(after.browser, before.browser + 1);
  assert.equal(after.browserBlocked, before.browserBlocked + 1);
  assert.equal(after.orders, before.orders + 1); // o2 (o was placed before the first count)
  const page = await (await fetch(`${BASE}/lp/${capiPage.slug}`)).text();
  const island = await (await fetch(BASE + /<script src="([^"]+)" defer><\/script>/.exec(page)![1])).text();
  assert.ok(island.includes('trackSingleCustom') && island.includes('/lp-api/fx/'));
});

test('test event: one marked Purchase with Meta\'s answer shown; a refused token warns on «البكسل» and the home', async () => {
  const noCode = await admin(`/pixels/${capiPx}/test-event`, { method: 'POST', body: '{}' });
  assert.equal(noCode.status, 400);
  const r = await j(await admin(`/pixels/${capiPx}/test-event`, { method: 'POST', body: JSON.stringify({ code: 'TEST98765' }) }));
  assert.equal(r.ok, true); assert.equal(r.eventsReceived, 1); assert.match(r.fbtraceId, /^FT/);
  const call = graphCalls.find((c) => c.body.data?.[0]?.event_id === r.eventId)!;
  assert.equal(call.body.test_event_code, 'TEST98765');
  const d = call.body.data[0];
  assert.deepEqual([d.event_name, d.custom_data.value, d.custom_data.order_id], ['Purchase', 1, 'TEST']);
  assert.deepEqual(Object.keys(d.user_data).sort(), ['client_user_agent', 'external_id', 'fbp']);
  assert.ok((await pxLog()).find((s) => s.eventId === r.eventId)?.test);
  // A test send is never counted as an order's send.
  assert.equal((await pxDaily()).serverAccepted, (await pxLog()).filter((s) => s.ok && !s.test && s.orderNumber).length);

  // A second pixel whose token Meta refuses, and a third with none.
  const bad = await j(await admin('/pixels', { method: 'POST', body: JSON.stringify({ platform: 'META', pixelId: '987654321098766', name: 'منتهي' }) }));
  await admin(`/pixels/${bad.id}`, { method: 'PATCH', body: JSON.stringify({ capiToken: 'EAAG-expired-token-0987654321', pageIds: [capiPage.id] }) });
  graphReplies.push({ status: 400, body: { error: { message: 'Error validating access token: Session has expired. EAAG-expired-token-0987654321', type: 'OAuthException', code: 190, error_subcode: 463, fbtrace_id: 'TRX-190' } }, match: (u) => u.startsWith('/987654321098766/') });
  const none = await j(await admin('/pixels', { method: 'POST', body: JSON.stringify({ platform: 'META', pixelId: '987654321098767', name: 'بلا رمز' }) }));
  try {
    const t = await j(await admin(`/pixels/${bad.id}/test-event`, { method: 'POST', body: JSON.stringify({ code: 'TEST1' }) }));
    assert.deepEqual([t.ok, t.httpStatus, t.errorCode, t.fbtraceId], [false, 400, 190, 'TRX-190']);
    assert.ok(!JSON.stringify(t).includes('EAAG-expired'));
    assert.equal(t.warnings[0].code, 'token_invalid');
    assert.equal((await admin(`/pixels/${none.id}/test-event`, { method: 'POST', body: JSON.stringify({ code: 'TEST1' }) })).status, 400);
    const health = (await j(await admin('/pixels/health'))).pixels;
    assert.equal(health.find((p: any) => p.id === bad.id).warnings[0].level, 'error');
    assert.equal(health.find((p: any) => p.id === none.id).warnings[0].code, 'no_token');
    const home = await j(await admin('/home'));
    assert.ok(home.pixelWarnings.some((w: any) => w.pixel === 'منتهي' && w.code === 'token_invalid'));
    assert.ok(home.pixelWarnings.some((w: any) => w.pixel === 'بلا رمز' && w.code === 'no_token'));
    // A real order: the failed pixel retries, the healthy one is unaffected and still counts once.
    const o = await j(await post(capiPage.slug, form()));
    await waitFor(async () => (await pxLog(bad.id)).some((s) => s.eventId === o.eventId));
    await waitFor(async () => (await pxLog()).some((s) => s.eventId === o.eventId && s.ok));
    assert.equal((await pxLog(bad.id)).find((s) => s.eventId === o.eventId).errorCode, 190);
  } finally {
    graphReplies.length = 0;
    await admin(`/pixels/${bad.id}`, { method: 'DELETE' }); await admin(`/pixels/${none.id}`, { method: 'DELETE' });
  }
});

test('funnel events: Meta custom events from the server with the browser\'s id, once each, no name or phone', async () => {
  const fx = (e: string, d: object = {}, id = `fx-${randomUUID()}`) => fetch(`${BASE}/lp-api/fx/${capiPage.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ e, id, d, attr: { fbp: 'fb.1.1700000000000.42', fbc: 'fb.1.1700000000000.clk' } }) }).then(() => id);
  const callsOf = (id: string) => graphCalls.filter((c) => c.url.startsWith(`/${META_PX}/`) && c.body.data?.[0]?.event_id === id);
  const logged = (id: string) => waitFor(async () => (await pxLog()).some((s) => s.eventId === id));
  const one = async (id: string) => { await waitFor(async () => callsOf(id).length > 0); return callsOf(id)[0]; };

  const offerId = await fx('OfferSelected', { offer_id: 'of-h2', value: 1, qty: 99, offer_name: 'forged' });
  const offer = await one(offerId);
  assert.equal(offer.url, `/${META_PX}/events`);
  const od = offer.body.data[0];
  assert.equal(od.event_name, 'OfferSelected'); assert.equal(od.action_source, 'website');
  // The OMS's own offer, not what the browser claimed.
  assert.equal(od.custom_data.offer_id, 'of-h2'); assert.equal(od.custom_data.value, 22); assert.equal(od.custom_data.currency, 'JOD');
  assert.notEqual(od.custom_data.offer_name, 'forged'); assert.equal(od.custom_data.qty, 2);
  // «ثلاث عبوات + واحدة هدية»: the OMS says quantity 4, and 4 is what the event carries.
  assert.equal((await one(await fx('OfferSelected', { offer_id: 'of-h3', qty: 1 }))).body.data[0].custom_data.qty, 4);
  assert.equal(od.user_data.fbp, 'fb.1.1700000000000.42'); assert.equal(od.user_data.fbc, 'fb.1.1700000000000.clk');
  assert.ok(od.user_data.client_user_agent); assert.equal(od.user_data.ph, undefined); assert.equal(od.user_data.fn, undefined);

  await logged(offerId);
  await fx('OfferSelected', { offer_id: 'of-h2' }, offerId); // the same id again
  const gov = await one(await fx('GovernorateSelected', { governorate: 'عمّان' }));
  assert.equal(gov.body.data[0].custom_data.governorate, 'عمّان');
  const typed = await one(await fx('GovernorateSelected', { governorate: 'حي النزهة شارع 5' }));
  assert.equal(typed.body.data[0].custom_data.governorate, undefined);
  const start = await one(await fx('FormStart', { value: 22 }));
  assert.equal(start.body.data[0].event_name, 'FormStart');
  const ignored = [await fx('AbandonedCart'), await fx('Purchase'), await fx('FormStart', {}, 'ev-not-a-funnel-id'), await fx('OfferSelected', { offer_id: 'no-such-offer' })];
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(callsOf(offerId).length, 1);
  for (const id of ignored) assert.equal(callsOf(id).length, 0);
  assert.ok(!graphCalls.some((c) => /^\/(tt|snap|ga)\//.test(c.url) && JSON.stringify(c.body).includes(offerId)), 'Meta only');

  // AbandonedCart rides with the cart itself, once the phone is valid; the phone never goes to Meta.
  const cartId = `fx-${randomUUID()}`, phone = '0791234567';
  const lead = (fxId: string) => fetch(`${BASE}/lp-api/lead/${capiPage.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ key: randomUUID(), name: 'سلمى خالد', phone, city: 'عمّان', attr: { fbp: 'fb.1.1700000000000.42' }, fx: fxId, offerId: 'of-h1' }) });
  await lead(cartId);
  const cart = await one(cartId);
  const raw = JSON.stringify(cart.body);
  assert.equal(cart.body.data[0].event_name, 'AbandonedCart'); assert.equal(cart.body.data[0].custom_data.value, 15);
  assert.ok(!raw.includes('0791234567') && !raw.includes('791234567') && !raw.includes('سلمى'));
  assert.equal(cart.body.data[0].user_data.ph, undefined);
  await logged(cartId);
  await lead(cartId);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(callsOf(cartId).length, 1);
  // Each send is in the delivery log, not counted as an order's.
  assert.ok((await pxLog()).some((s) => s.eventId === cartId && s.eventName === 'AbandonedCart' && s.ok && !s.orderNumber));
});

// ── «البكسل» like the OMS screen: scopes, the verified token, custom conversions, the order-status hook, matching data ──
const CC_PX = '111122223333444';
let ccPage = { id: '', slug: '' }, ccPx = '', ccSecret = '';
const cfgPx = async (pageSlug: string) => JSON.parse(/id="lp-cfg"[^>]*>([^<]*)</.exec(await (await fetch(`${BASE}/lp/${pageSlug}`)).text())![1]).px as any[];
const metaCalls = (eventName: string, orderNumber: string) => graphCalls.filter((c) => c.body.data?.[0]?.event_name === eventName && c.body.data?.[0]?.custom_data?.order_id === orderNumber);
function statusHeaders(body: string, opts: { secret?: string; ts?: string; event?: string; delivery?: string } = {}) {
  const ts = opts.ts ?? String(Date.now());
  return { 'content-type': 'application/json', 'x-zaki-event': opts.event ?? 'pages.order_status', 'x-zaki-delivery': opts.delivery ?? randomUUID(), 'x-zaki-timestamp': ts,
    'x-zaki-signature': `sha256=${createHmac('sha256', opts.secret ?? ccSecret).update(`${ts}.${body}`).digest('hex')}` };
}
const statusBody = (orderNumber: string, status: string, over: object = {}) => JSON.stringify({ event: 'pages.order_status', at: new Date().toISOString(),
  data: { idempotency_key: `pages.order_status:co1:${orderNumber}:${status}`, order_id: randomUUID(), order_number: orderNumber, page_id: ccPage.id, status, status_at: new Date().toISOString(), ...over } });
const sendStatus = (body: string, h = statusHeaders(body)) => fetch(`${BASE}/webhooks/oms/order-status`, { method: 'POST', headers: h, body });

test('pixel scope: a country pixel loads only on pages selling in that country; landing-only skips nothing on a landing page', async () => {
  const pg = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'تحويلات', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  await admin(`/pages/${pg.id}/publish`, { method: 'POST' });
  ccPage = { id: pg.id, slug: pg.slug };
  const px = await j(await admin('/pixels', { method: 'POST', body: JSON.stringify({ platform: 'META', pixelId: CC_PX, name: 'تحويلات' }) }));
  ccPx = px.id;
  assert.equal(px.scope, 'ALL');
  assert.ok((await cfgPx(pg.slug)).some((p) => p.pixelId === CC_PX));
  assert.equal((await admin(`/pixels/${px.id}`, { method: 'PATCH', body: JSON.stringify({ scope: 'COUNTRY', country: 'SY' }) })).status, 200);
  assert.ok(!(await cfgPx(pg.slug)).some((p) => p.pixelId === CC_PX), 'a Syrian pixel stays off a Jordanian page');
  assert.equal((await admin(`/pixels/${px.id}`, { method: 'PATCH', body: JSON.stringify({ scope: 'COUNTRY', country: 'XX' }) })).status, 400);
  await admin(`/pixels/${px.id}`, { method: 'PATCH', body: JSON.stringify({ scope: 'LANDING' }) });
  assert.ok((await cfgPx(pg.slug)).some((p) => p.pixelId === CC_PX));
  await admin(`/pixels/${px.id}`, { method: 'PATCH', body: JSON.stringify({ scope: 'PAGES', pageIds: [pg.id] }) });
  const listed = (await j(await admin('/pixels')));
  const me = listed.pixels.find((p: any) => p.id === px.id);
  assert.deepEqual([me.scope, me.pageIds], ['PAGES', [pg.id]]);
  assert.ok(listed.countries.some((x: any) => x.code === 'JO') && listed.pages.some((x: any) => x.id === pg.id));
  assert.equal(me.status.lastAt, null);
});

test('pixel scope: a row written by the old code (no scope) still fires on the same pages', async () => {
  const pg = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'قديم', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  await admin(`/pages/${pg.id}/publish`, { method: 'POST' });
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(join(dir, 'zaki-pages.db'));
  const ws = (d.prepare('SELECT workspace_id FROM pages WHERE id=?').get(pg.id) as any).workspace_id;
  const ins = d.prepare(`INSERT INTO pixels(id,workspace_id,platform,pixel_id,name,page_ids,created_at) VALUES(?,?,?,?,?,?,?)`);
  ins.run(randomUUID(), ws, 'META', '555500001111222', 'legacy-one', JSON.stringify([pg.id]), Date.now());
  ins.run(randomUUID(), ws, 'META', '555500001111333', 'legacy-other', JSON.stringify(['another-page']), Date.now());
  d.close();
  const ids = (await cfgPx(pg.slug)).map((p) => p.pixelId);
  assert.ok(ids.includes('555500001111222'));
  assert.ok(!ids.includes('555500001111333'));
});

// 21/11: every real CAPI token failed with «(#100) Missing Permission» — the check READ the pixel (GET /{id}?fields=),
// which a CAPI system-user token is not made for. It now SENDS one test event, and says what Meta says about the token.
test('custom conversions: the CAPI token is checked by sending one «ZakiVerify» test event; a refused one saves nothing, says Meta’s full words, and is never shown or logged', async () => {
  graphReplies.push({ status: 200, body: { data: { app_id: '111', application: 'Conversions API App', type: 'SYSTEM_USER', is_valid: true, expires_at: 0, scopes: ['ads_management', 'business_management'], granular_scopes: [{ scope: 'business_management', target_ids: ['244005882122118'] }] } }, match: (u) => u.startsWith('/debug_token?') });
  graphReplies.push({ once: true, status: 403, body: { error: { message: '(#100) Missing Permission', type: 'OAuthException', code: 100, error_subcode: 33, fbtrace_id: 'TRX-V' } }, match: (u) => u === `/${CC_PX}/events` });
  const bad = await admin(`/pixels/${ccPx}/capi`, { method: 'PUT', body: JSON.stringify({ token: 'EAAG-refused-token-0000000000' }) });
  assert.equal(bad.status, 400);
  const refusal = await j(bad);
  assert.match(refusal.error, /ما انحفظ شي/);
  // Meta's own message, code, subcode and trace — not a generic sentence.
  for (const part of ['(#100) Missing Permission', 'الكود 100', 'الكود الفرعي 33', 'fbtrace_id: TRX-V']) assert.ok(refusal.error.includes(part), part);
  // The diagnostic comes back with the refusal: app, kind, business, permissions, expiry — and never the token.
  assert.deepEqual(refusal.diagnostic, { app: 'Conversions API App', type: 'SYSTEM_USER', valid: true, scopes: ['ads_management', 'business_management'], expiresAt: 0, business: '244005882122118' });
  assert.ok(!JSON.stringify(refusal).includes('EAAG-refused'));
  assert.equal((await j(await admin('/pixels'))).pixels.find((p: any) => p.id === ccPx).capiHint, '');
  const ok = await j(await admin(`/pixels/${ccPx}/capi`, { method: 'PUT', body: JSON.stringify({ token: 'EAAG-good-cc-token-1234567890' }) }));
  assert.ok(ok.capiHint && !JSON.stringify(ok).includes('EAAG-good'));
  assert.equal(ok.diagnostic.type, 'SYSTEM_USER');
  // The check is a SEND, never a read of the pixel object.
  assert.ok(!graphCalls.some((c) => c.url.startsWith(`/${CC_PX}?`)), 'no GET on the pixel any more');
  const checks = graphCalls.filter((c) => c.url === `/${CC_PX}/events` && c.body.data?.[0]?.event_name === 'ZakiVerify');
  assert.equal(checks.length, 2);
  for (const c of checks) {
    assert.equal(c.body.test_event_code, 'ZAKIVERIFY', 'Test Events only, never the reports');
    const ev = c.body.data[0];
    assert.equal(ev.action_source, 'website');
    assert.deepEqual(Object.keys(ev.user_data).sort(), ['client_user_agent', 'em']);
    assert.match(ev.user_data.em[0], /^[0-9a-f]{64}$/, 'a hashed dummy address, no customer data');
    assert.ok(!c.url.includes('EAAG'), 'the token never travels in the events address');
  }
  graphReplies.splice(graphReplies.findIndex((r) => r.match('/debug_token?', {})), 1);
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(join(dir, 'zaki-pages.db'));
  const audit = JSON.stringify(d.prepare(`SELECT * FROM audit_log WHERE target=?`).all(ccPx));
  d.close();
  assert.ok(!audit.includes('EAAG'), 'never in the audit log');
});

test('order body: matching data at top level, additive; no visitor IP; cc_sender only once custom conversions are on', async () => {
  const attr = { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: '120210000000000009', utm_content: '120210000000000123', utm_term: '120210000000000555', ad_name: 'إعلان العسل', fbclid: 'clk42', fbp: 'fb.1.1700000000000.77' };
  const o = await j(await post(ccPage.slug, form({ attr })));
  const mo = (await mockOrders()).find((x) => x.orderNumber === o.orderNumber)!.payload;
  assert.equal(mo.browser_event_id, o.eventId); assert.equal(mo.event_id, o.eventId);
  assert.equal(mo.fbp, 'fb.1.1700000000000.77'); assert.match(mo.fbc, /^fb\.1\.\d+\.clk42$/);
  // The first Meta pixel that runs on this page (one set for every page earlier in this file comes before ours).
  const firstMeta = (await cfgPx(ccPage.slug)).find((p) => p.platform === 'META').pixelId;
  assert.equal(mo.pixel_id, firstMeta); assert.match(mo.pixel_id, /^\d+$/); assert.equal(mo.page_id, ccPage.id); assert.equal(mo.landingPageId, ccPage.id); assert.equal(mo.page_slug, ccPage.slug);
  assert.match(mo.event_source_url, new RegExp(`/lp/${ccPage.slug}$`));
  assert.deepEqual([mo.utm_source, mo.utm_medium, mo.utm_campaign, mo.utm_content, mo.utm_term, mo.ad_id, mo.ad_name], [attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term, attr.utm_content, attr.ad_name]);
  assert.equal(mo.client_ip, undefined); assert.equal(mo.cc_sender, undefined);
  assert.ok(mo.attribution.ad_id, 'the attribution object is still sent as before');
});

test('custom conversions: form sent / confirmed / delivered each go once to Meta under their own name, from the order-status hook', async () => {
  const mk = (moment: string, eventName: string) => admin('/conversions', { method: 'POST', body: JSON.stringify({ pixelId: ccPx, moment, name: moment, eventName }) });
  assert.equal((await mk('confirmed', 'Purchase')).status, 400, 'a standard name would double count');
  for (const [m, e] of [['submit', 'OrderSubmitted'], ['confirmed', 'OrderConfirmed'], ['delivered_paid', 'OrderDelivered']]) assert.equal((await mk(m, e)).status, 200);
  assert.equal((await mk('confirmed', 'OrderConfirmed2')).status, 409);
  // The hook's secret: made here, shown once, never again.
  const made = await j(await admin('/settings/status-hook', { method: 'POST' }));
  ccSecret = made.secret;
  assert.match(made.url, /\/webhooks\/oms\/order-status$/); assert.ok(ccSecret.length >= 16);
  const shown = await j(await admin('/settings/status-hook'));
  assert.equal(shown.set, true); assert.equal(shown.secret, undefined);

  const f = form({ full_name: 'سامي حداد' }), phone = f.phone as string;
  const o = await j(await post(ccPage.slug, f));
  assert.ok(o.orderNumber, JSON.stringify(o));
  const mo = (await mockOrders()).find((x) => x.orderNumber === o.orderNumber)!.payload;
  assert.equal(mo.cc_sender, 'pages', 'the OMS is told Pages sends this order\'s custom conversions');
  await waitFor(async () => metaCalls('OrderSubmitted', o.orderNumber).length > 0);
  const sub = metaCalls('OrderSubmitted', o.orderNumber)[0];
  assert.equal(sub.url, `/${CC_PX}/events`);
  const d0 = sub.body.data[0];
  assert.equal(d0.action_source, 'website'); assert.deepEqual(d0.user_data.ph, [createHash('sha256').update(`962${phone.slice(1)}`).digest('hex')]);
  assert.deepEqual(d0.user_data.fn, [createHash('sha256').update('سامي').digest('hex')]);
  assert.ok(!JSON.stringify(sub.body).includes(phone.slice(1)) && !JSON.stringify(sub.body).includes('سامي'), 'never raw');
  assert.notEqual(d0.event_id, o.eventId, 'its own id: it is not the browser event');

  // Refused: bad signature, stale, unknown event (2xx, ignored).
  const cb = statusBody(o.orderNumber, 'confirmed');
  assert.equal((await sendStatus(cb, statusHeaders(cb, { secret: 'wrong-secret-0000000000' }))).status, 401);
  assert.equal((await sendStatus(cb, statusHeaders(cb, { ts: String(Date.now() - 10 * 60_000) }))).status, 401);
  const other = await sendStatus(cb, statusHeaders(cb, { event: 'pages.something_else' }));
  assert.equal(other.status, 200); assert.equal((await j(other)).ignored, true);
  // Accepted once; the replay (same idempotency key, a retry from the OMS) does nothing.
  const first = await j(await sendStatus(cb));
  assert.deepEqual([first.matched, first.moment, first.queued], [true, 'confirmed', 1]);
  assert.equal((await j(await sendStatus(cb))).duplicate, true);
  // The order's state comes back to Pages, and the dashboard counts it once (it used to stay «new», 0/0 confirmed).
  const stateOf = async () => (await j(await admin('/orders'))).orders.find((x: any) => x.order_number === o.orderNumber)?.oms_state;
  const confirmedCount = async () => { const { DatabaseSync } = await import('node:sqlite'); const d = new DatabaseSync(join(dir, 'zaki-pages.db')); d.exec('PRAGMA busy_timeout=5000'); const n = (d.prepare('SELECT COALESCE(SUM(confirmed),0) n FROM stats_daily WHERE page_id=?').get(ccPage.id) as { n: number }).n; d.close(); return Number(n); };
  assert.equal(await stateOf(), 'confirmed');
  const counted = await confirmedCount();
  assert.ok(counted >= 1);
  // The app-events webhook reporting the same confirmation adds nothing either.
  const legacy = JSON.stringify({ event: 'order.confirmed', at: new Date().toISOString(), data: { orderNumber: o.orderNumber } });
  await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: signed(legacy), body: legacy });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await confirmedCount(), counted, 'the same confirmation is not counted twice');
  await waitFor(async () => metaCalls('OrderConfirmed', o.orderNumber).length > 0);
  // Delivered (= paid on delivery) fires its own, once.
  const db2 = statusBody(o.orderNumber, 'delivered');
  assert.equal((await j(await sendStatus(db2))).moment, 'delivered_paid');
  await waitFor(async () => metaCalls('OrderDelivered', o.orderNumber).length > 0);
  // Cancelled is recorded, nothing sent.
  assert.equal((await j(await sendStatus(statusBody(o.orderNumber, 'cancelled')))).moment, undefined);
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(metaCalls('OrderSubmitted', o.orderNumber).length, 1);
  assert.equal(metaCalls('OrderConfirmed', o.orderNumber).length, 1);
  assert.equal(metaCalls('OrderDelivered', o.orderNumber).length, 1);
  const convs = (await j(await admin('/conversions'))).conversions;
  assert.ok(convs.every((c: any) => c.stats.sent >= 1));
  // A send is in the pixel's delivery log, so the status line counts it.
  const st = (await j(await admin('/pixels'))).pixels.find((p: any) => p.id === ccPx).status;
  assert.ok(st.today >= 3 && st.lastEvent);
});

test('custom conversions: an order delivered more than 7 days after it was placed is «متأخّر» and not sent', async () => {
  const o = await j(await post(ccPage.slug, form()));
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(join(dir, 'zaki-pages.db'));
  d.prepare('UPDATE orders SET created_at=? WHERE order_number=?').run(Date.now() - 8 * 864e5, o.orderNumber);
  d.close();
  const r = await j(await sendStatus(statusBody(o.orderNumber, 'delivered')));
  assert.equal(r.queued, 1);
  await new Promise((res) => setTimeout(res, 1200));
  assert.equal(metaCalls('OrderDelivered', o.orderNumber).length, 0);
  const late = (await j(await admin('/conversions'))).conversions.find((c: any) => c.moment === 'delivered_paid').stats.late;
  assert.ok(late >= 1);
  assert.ok((await j(await admin('/pixels'))).pixels.find((p: any) => p.id === ccPx).status.late >= 1);
  // An order the OMS names on another page is not acted on.
  const o2 = await j(await post(ccPage.slug, form()));
  assert.equal((await j(await sendStatus(statusBody(o2.orderNumber, 'confirmed', { page_id: 'some-other-page' })))).matched, false);
});

test('Dataset: with one set (and accepted by Meta), the server events go to it instead of the pixel', async () => {
  assert.equal((await admin(`/pixels/${ccPx}/capi`, { method: 'PUT', body: JSON.stringify({ datasetId: '12ab' }) })).status, 400);
  assert.equal((await admin(`/pixels/${ccPx}/capi`, { method: 'PUT', body: JSON.stringify({ datasetId: '999988887777' }) })).status, 200);
  const o = await j(await post(ccPage.slug, form()));
  await waitFor(async () => graphCalls.some((c) => c.url === '/999988887777/events' && c.body.data?.[0]?.event_id === o.eventId));
  await admin(`/pixels/${ccPx}/capi`, { method: 'PUT', body: JSON.stringify({ datasetId: '' }) });
});

// ── the assistant sends pictures from «مكتبة الصور»: only this product's, of the kind asked, never twice ──
async function libraryImage(color: string): Promise<{ id: string; url: string }> {
  const { default: sharp } = await import('sharp');
  const png = await sharp({ create: { width: 300, height: 300, channels: 3, background: color } }).png().toBuffer();
  const f = new FormData(); f.set('file', new File([new Uint8Array(png) as BlobPart], 'p.png'));
  const up = await j(await fetch(`${BASE}/admin-api/media`, { method: 'POST', headers: { cookie }, body: f }));
  const row = (await j(await admin('/media'))).media.find((m: any) => m.url === up.url);
  return { id: row.id, url: up.url };
}
const tag = (id: string, body: object) => admin(`/media/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
/** The result of the last call to `name` in what the model was given most recently. */
const toolResult = (name: string) => {
  const msgs = claudeCalls.at(-1).messages as any[];
  const call = msgs.flatMap((m) => m.tool_calls ?? []).filter((c: any) => c.function.name === name).at(-1);
  return JSON.parse(msgs.find((m) => m.role === 'tool' && m.tool_call_id === call.id).content);
};

test('library: an image is linked to one product with a kind and a caption; untagged images stay as they were', async () => {
  const plain = await libraryImage('#111111');
  const a = await libraryImage('#222222');
  const before = (await j(await admin('/media'))).media.find((m: any) => m.id === plain.id);
  assert.equal(before.product_id, null, 'an untagged image carries no product');
  assert.equal(before.kind, null);
  assert.equal(before.caption, '');
  assert.equal((await tag(a.id, { productId: 'prod-honey', kind: 'review', caption: 'x'.repeat(121) })).status, 400, 'a caption is short');
  assert.equal((await tag(a.id, { productId: 'prod-honey', kind: 'gif' })).status, 400);
  assert.equal((await tag('nope', { productId: 'prod-honey' })).status, 404);
  const ok = await j(await tag(a.id, { productId: 'prod-honey' }));
  assert.equal(ok.media.kind, 'product', 'a linked image is a product photo unless told otherwise');
  const cleared = await j(await tag(a.id, { productId: null, kind: 'review', caption: 'تعليق' }));
  assert.equal(cleared.media.product_id, null);
  assert.equal(cleared.media.kind, null, 'unlinked: no kind');
  assert.ok((await j(await admin('/media?kind=none'))).media.some((m: any) => m.id === plain.id));
  assert.ok(!(await j(await admin('/media?product=prod-honey'))).media.some((m: any) => m.id === plain.id));
  const asEditor = await fetch(`${BASE}/admin-api/media/${a.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: await loginAs('editor@x.co') }, body: JSON.stringify({ productId: 'prod-honey' }) });
  assert.equal(asEditor.status, 200, 'an editor tags images as they upload them');
  await tag(a.id, { productId: null });
});

test('chat images: a product with no photos says so; the tool sends only this product\'s photos of the kind, never twice; stored, replayed, relayed', async () => {
  // Nothing linked yet: the model is told there are none, and the tool refuses gracefully.
  const empty = await newChat();
  const r0 = await say(empty, 'في صور؟', { tools: [{ name: 'get_product_information', input: {} }] }, { tools: [{ name: 'send_images', input: { kind: 'product' } }] }, { text: 'للأسف ما عندي صور هون.' });
  assert.equal(evs(r0, 'images').length, 0);
  assert.equal(toolResult('get_product_information').photos.product, 0);
  assert.match(toolResult('get_product_information').photos.note, /No photos/);
  assert.match(toolResult('send_images').error, /no product photos/);
  assert.equal(evs(r0, 'tool_done').find((t) => t.name === 'send_images').ok, false);
  assert.equal(evs(r0, 'bubble').at(-1).text, 'للأسف ما عندي صور هون.');

  const p1 = await libraryImage('#aa0000'), p2 = await libraryImage('#00aa00'), rv = await libraryImage('#0000aa'), other = await libraryImage('#aaaa00');
  assert.equal((await tag(p1.id, { productId: 'prod-honey', kind: 'product', caption: 'العبوة من قريب' })).status, 200);
  assert.equal((await tag(p2.id, { productId: 'prod-honey', kind: 'product', caption: '' })).status, 200);
  assert.equal((await tag(rv.id, { productId: 'prod-honey', kind: 'review', caption: 'زبونة من عمّان جربته شهر' })).status, 200);
  assert.equal((await tag(other.id, { productId: 'prod-shirt', kind: 'review', caption: 'قميص' })).status, 200);
  const info = await j(await admin('/product-info/prod-honey'));
  assert.equal(info.images.product, 2);
  assert.equal(info.images.review, 1);

  const ch = await newChat();
  const r1 = await say(ch, 'شو رأي الناس فيه؟', { tools: [{ name: 'get_product_information', input: {} }] }, { tools: [{ name: 'send_images', input: { kind: 'review', count: 4 } }] }, { text: 'هي تجربة زبونة من عمّان 👌' });
  const photos = toolResult('get_product_information').photos;
  assert.deepEqual([photos.product, photos.review], [2, 1], 'the model knows what it can send');
  const sent = evs(r1, 'images');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].images.map((i: any) => i.url), [rv.url], 'only this product\'s review, never another product\'s');
  assert.equal(sent[0].images[0].caption, 'زبونة من عمّان جربته شهر');
  const res = toolResult('send_images');
  assert.equal(res.sent, 1);
  assert.deepEqual(res.captions, ['زبونة من عمّان جربته شهر']);
  assert.ok(res.note.startsWith('[أرسلت 1 صورة: رأي عميل]'), 'the model reads a placeholder');
  assert.ok(!JSON.stringify(claudeCalls.at(-1).messages).includes('/m/'), 'the model never sees a picture link');

  // Again: nothing new to send.
  await say(ch, 'في غيرها؟', { tools: [{ name: 'send_images', input: { kind: 'review' } }] }, { text: 'هاد كل اللي عندي.' });
  assert.match(toolResult('send_images').error, /already sent/);
  // Product photos, one then the rest: no repeats.
  const r2 = await say(ch, 'بدي شوف صورته', { tools: [{ name: 'send_images', input: { kind: 'product', count: 1 } }] }, { text: 'تفضل' });
  const r3 = await say(ch, 'كمان', { tools: [{ name: 'send_images', input: { kind: 'product', count: 4 } }] }, { text: 'وهي كمان وحدة' });
  assert.deepEqual(evs(r2, 'images')[0].images.map((i: any) => i.url), [p1.url]);
  assert.deepEqual(evs(r3, 'images')[0].images.map((i: any) => i.url), [p2.url]);
  assert.equal(toolResult('send_images').more_available, 0);
  const seen = JSON.stringify(claudeCalls.at(-1).messages);
  assert.ok(seen.includes('[أرسلت 1 صورة: رأي عميل]') && seen.includes('[أرسلت 1 صورة: صورة المنتج]'), 'the history keeps a placeholder for each');

  // A reload shows the pictures where they were.
  const v = await j(await chatGet(ch, ch.token));
  const pics = v.messages.filter((m: any) => m.images);
  assert.equal(pics.length, 3);
  assert.deepEqual(pics[0].images, [{ url: rv.url, caption: 'زبونة من عمّان جربته شهر', w: 300, h: 300 }]);
  assert.equal(pics[0].role, 'assistant');
  assert.equal(pics[0].text, '');
  const order = v.messages.map((m: any) => (m.images ? 'img' : m.text));
  assert.ok(order.indexOf('img') < order.indexOf('هي تجربة زبونة من عمّان 👌'), 'the pictures come before the words about them');
  const file = await fetch(`${BASE}${rv.url}`);
  assert.equal(file.status, 200, 'the link serves the picture');
  assert.equal(file.headers.get('content-type'), 'image/webp');

  // The OMS inbox gets the pictures: the text alone still shows the caption and a public link; `images` carries the links.
  await waitFor(async () => !!(await mockThread(ch.id))?.lines.some((l: any) => l.images));
  const line = (await mockThread(ch.id)).lines.find((l: any) => l.images);
  assert.equal(line.role, 'bot');
  assert.deepEqual(line.images, [`${BASE}${rv.url}`]);
  assert.ok(line.text.includes('زبونة من عمّان جربته شهر') && line.text.includes(`${BASE}${rv.url}`));

  // The conversation log shows them too.
  const log = await j(await admin(`/chats/${ch.id}`));
  const shown = log.messages.filter((m: any) => m.kind === 'images');
  assert.equal(shown.length, 3);
  assert.equal(shown[0].images[0].url, rv.url);
  assert.ok(log.messages.some((m: any) => m.kind === 'tool' && m.text.startsWith('send_images(')));

  // The owner's test chat sends them the same way, and reaches no inbox.
  const t = await j(await admin('/assistant/test', { method: 'POST', body: JSON.stringify({ productId: 'prod-honey' }) }));
  const tr = await adminSay(t.id, 'في صور؟', { tools: [{ name: 'send_images', input: { kind: 'product', count: 2 } }] }, { text: 'تفضل' });
  assert.deepEqual(tr.events.filter((e) => e.ev === 'images')[0].data.images.map((i: any) => i.url), [p1.url, p2.url]);
  assert.equal((await j(await admin(`/assistant/test/${t.id}`))).messages.filter((m: any) => m.images).length, 1);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await mockThread(t.id), undefined);
});
