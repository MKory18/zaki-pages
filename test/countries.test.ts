// Several countries, like the OMS: each country has its own OMS token, its own pages, orders, carts and chats.
// End to end against a real server process and the mock OMS, whose system tokens may be bound to one country.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PORT = 4931, OMS = 4932, PORT_B = 4934;
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`;
const ENV_KEY = 'k'.repeat(32);
const dir = mkdtempSync(join(tmpdir(), 'zpc-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: ENV_KEY, OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', ZP_LEAD_QUIET_MS: '0', ZP_JOB_MS: '300', TRUST_PROXY: 'true',
  ZP_CHAT_PULL_MS: '300', AI_API_KEY: 'zk-unused-model-key', AI_BASE_URL: 'http://127.0.0.1:9/v1',
};
const procs: ChildProcess[] = [];
let cookie = '';
let ipN = 0;
const ip = () => ({ 'x-forwarded-for': `10.7.${Math.floor(++ipN / 250)}.${ipN % 250}` });
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}, base = BASE, ck = cookie) => fetch(`${base}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie: ck, ...(init.headers ?? {}) } });
const sysToken = () => `zk1_${randomBytes(32).toString('base64url')}`;
const tail = (t: string) => t.slice(-6);
const mint = (token: string, country: string | null) => fetch(`${MOCK}/__mock/tokens`, { method: 'POST', body: JSON.stringify({ add: token, ...(country ? { country } : {}) }) });
const calls = async () => (await j(await fetch(`${MOCK}/__mock/calls`))).calls as { key: string; method: string; path: string }[];
const since = async (mark: number) => (await calls()).slice(mark);
const mockOrders = async () => (await j(await fetch(`${MOCK}/__mock/orders`))).orders as any[];
const mockCarts = async () => (await j(await fetch(`${MOCK}/__mock/carts`))).carts as any[];
const mockThreads = async () => (await j(await fetch(`${MOCK}/__mock/chat`))).threads as any[];
async function waitFor(fn: () => Promise<boolean>, ms = 10000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}
const login = async (base: string) => (await fetch(`${base}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ip() }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
const useCountry = async (cc: string) => assert.equal((await admin('/me/country', { method: 'PUT', body: JSON.stringify({ country: cc }) })).status, 200);
const order = (slug: string, over: object, base = BASE) => fetch(`${base}/lp-api/order/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ip() }, body: JSON.stringify({ full_name: 'أحمد علي', alt_phone: '', address: 'شارع المدينة 5', notes: '', website: '', ms: 5000, variant: 'a', attr: {}, ...over }) });
const syForm = () => ({ phone: `09${String(Math.floor(1e7 + Math.random() * 8e7))}`, city: 'دمشق', offerId: 'of-l1' });
const joForm = () => ({ phone: `079${String(Math.floor(1e6 + Math.random() * 8e6))}`, city: 'عمّان', offerId: 'of-h2' });
const db = () => { const d = new DatabaseSync(join(dir, 'zaki-pages.db')); d.exec('PRAGMA busy_timeout=5000'); return d; };

before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok && (await fetch(`${MOCK}/__mock/orders`)).ok, 15000);
  cookie = await login(BASE);
});
after(() => { procs.forEach((p) => p.kill()); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

const JO_TOKEN = sysToken(), SY_BOUND = sysToken();
let syPage = { id: '', slug: '' }, joPage = { id: '', slug: '' };

test('one country: an install from before countries is Syria, on the environment key, with every product as before', async () => {
  const me = await j(await admin('/me'));
  assert.equal(me.country, 'SY');
  assert.deepEqual(me.countries, [{ code: 'SY', name: 'سوريا' }]);
  const products = (await j(await admin('/products'))).products.map((p: any) => p.id).sort();
  assert.ok(products.includes('prod-lamp') && products.includes('prod-honey'), 'an every-country key: products of a country Pages was not given stay listed');
  assert.deepEqual(await j(await admin('/settings/oms-token')), { set: false, source: 'env', envSet: true }, 'the old answer, unchanged');
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'مصباح', productId: 'prod-lamp', structure: 'offer-first', design: 'cod-clean' }) }));
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  syPage = { id: c.id, slug: c.slug };
  const mark = (await calls()).length;
  const r = await order(syPage.slug, syForm());
  assert.equal(r.status, 200, await r.clone().text());
  assert.ok((await since(mark)).every((x) => x.key === 'env'));
});

test('adding a country: the owner chooses it and pastes its token; a token of another country is refused, nothing kept', async () => {
  await mint(JO_TOKEN, 'JO'); await mint(SY_BOUND, 'SY');
  const wrong = await admin('/countries', { method: 'POST', body: JSON.stringify({ country: 'JO', token: SY_BOUND }) });
  assert.equal(wrong.status, 400);
  const why = (await j(wrong)).error as string;
  assert.match(why, /سوريا/); assert.ok(!why.includes(SY_BOUND.slice(-8)), 'never the token');
  assert.equal((await j(await admin('/me'))).countries.length, 1, 'nothing added');
  assert.equal((await admin('/countries', { method: 'POST', body: JSON.stringify({ country: 'JO', token: sysToken() }) })).status, 400, 'a token the OMS does not know');
  const ok = await admin('/countries', { method: 'POST', body: JSON.stringify({ country: 'JO', token: JO_TOKEN }) });
  assert.equal(ok.status, 200, await ok.clone().text());
  const list = await j(await admin('/settings/oms-tokens'));
  assert.deepEqual(list.countries.map((c: any) => [c.country, c.source, c.last4 ?? '']), [['SY', 'env', ''], ['JO', 'settings', JO_TOKEN.slice(-4)]]);
  assert.ok(!JSON.stringify(list).includes(JO_TOKEN.slice(0, 12)) && !JSON.stringify(list).includes(JO_TOKEN.slice(-8)), 'only the last 4');
  assert.equal((await admin('/countries', { method: 'POST', body: JSON.stringify({ country: 'JO', token: JO_TOKEN }) })).status, 409);
  // Stored encrypted under its country; the audit says what changed, never the token.
  const d = db();
  const row = d.prepare(`SELECT value FROM app_secrets WHERE name='oms_api_token:JO'`).get() as { value: string };
  const audits = JSON.stringify(d.prepare(`SELECT * FROM audit_log WHERE action LIKE 'country.%' OR action='settings.oms_token'`).all());
  d.close();
  assert.match(row.value, /^v1:/); assert.ok(!row.value.includes(JO_TOKEN.slice(4, 20)));
  assert.ok(audits.includes('country.add') && !audits.includes(JO_TOKEN));
  // Only the owner adds a country or sees the tokens.
  assert.equal((await admin('/users', { method: 'POST', body: JSON.stringify({ email: 'ed@x.co', password: 'password-1234', role: 'editor' }) })).status, 200);
  const ed = await (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ip() }, body: JSON.stringify({ email: 'ed@x.co', password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
  assert.equal((await admin('/countries', { method: 'POST', body: JSON.stringify({ country: 'IQ', token: JO_TOKEN }) }, BASE, ed)).status, 403);
  assert.equal((await admin('/settings/oms-tokens', {}, BASE, ed)).status, 403);
  // An editor switches country too (the switcher is everyone's).
  assert.equal((await admin('/me/country', { method: 'PUT', body: JSON.stringify({ country: 'JO' }) }, BASE, ed)).status, 200);
});

test('the switcher: products, pages and the new page follow the country the owner works in', async () => {
  const me = await j(await admin('/me'));
  assert.deepEqual(me.countries.map((c: any) => c.code), ['SY', 'JO']);
  assert.equal(me.country, 'SY', 'the first country until switched');
  assert.deepEqual((await j(await admin('/products'))).products.map((p: any) => p.id), ['prod-lamp'], 'Jordan\'s products are Jordan\'s now');
  // A product of another country is refused here, with a sentence that says where it belongs.
  const refused = await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) });
  assert.equal(refused.status, 400); assert.match((await j(refused)).error, /الأردن/);
  assert.equal((await admin('/me/country', { method: 'PUT', body: JSON.stringify({ country: 'IQ' }) })).status, 400, 'a country that is not here');
  await useCountry('JO');
  assert.equal((await j(await admin('/me'))).country, 'JO', 'kept on the account');
  const jo = (await j(await admin('/products'))).products.map((p: any) => p.id).sort();
  assert.ok(jo.includes('prod-honey') && jo.includes('prod-shirt') && !jo.includes('prod-lamp'), jo.join());
  assert.deepEqual((await j(await admin('/pages'))).pages, [], 'Syria\'s pages are not here');
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  assert.equal((await admin(`/pages/${c.id}/publish`, { method: 'POST' })).status, 200);
  joPage = { id: c.id, slug: c.slug };
  assert.deepEqual((await j(await admin('/pages'))).pages.map((p: any) => [p.id, p.country]), [[joPage.id, 'JO']]);
  await useCountry('SY');
  assert.deepEqual((await j(await admin('/pages'))).pages.map((p: any) => p.id), [syPage.id]);
});

test('a page of one country never calls the OMS with another country\'s token: page, quote, order, upsell, cart', async () => {
  const mark = (await calls()).length;
  const html = await (await fetch(`${BASE}/lp/${joPage.slug}`)).text();
  assert.match(html, /عسل السدر/, 'the landing renders exactly as before');
  const q = await fetch(`${BASE}/lp-api/quote/${joPage.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ip() }, body: JSON.stringify({ offerId: 'of-h2', city: 'عمّان' }) });
  assert.equal(q.status, 200);
  const r = await order(joPage.slug, joForm());
  assert.equal(r.status, 200, await r.clone().text());
  const receipt = await j(r);
  assert.match(receipt.orderNumber, /^JO-/);
  if (receipt.postOrderOffer) {
    const up = await fetch(`${BASE}/lp-api/upsell/${joPage.slug}/${receipt.orderNumber}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ip() }, body: JSON.stringify({ token: receipt.addonToken, offerId: receipt.postOrderOffer.id }) });
    assert.equal(up.status, 200, await up.clone().text());
  }
  const phone = `079${String(Math.floor(1e6 + Math.random() * 8e6))}`;
  await fetch(`${BASE}/lp-api/lead/${joPage.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Mobile', ...ip() }, body: JSON.stringify({ key: randomUUID(), name: 'سلمى', phone, city: 'عمّان' }) });
  await waitFor(async () => (await mockCarts()).some((c) => c.phone === `962${phone.slice(1)}`));
  const cart = (await mockCarts()).find((c) => c.phone === `962${phone.slice(1)}`);
  assert.equal(cart.country, 'JO', 'stamped with the key\'s country');
  const jo = (await since(mark)).filter((x) => !x.path.startsWith('/chat/') && x.path !== '/health');
  assert.ok(jo.length >= 4, JSON.stringify(jo));
  assert.ok(jo.every((x) => x.key === tail(JO_TOKEN)), `every call of the Jordan page carries Jordan's token: ${JSON.stringify(jo)}`);
  // And the Syrian page still goes with Syria's key only.
  const mark2 = (await calls()).length;
  assert.equal((await order(syPage.slug, syForm())).status, 200);
  const sy = (await since(mark2)).filter((x) => !x.path.startsWith('/chat/') && x.path !== '/health');
  assert.ok(sy.length && sy.every((x) => x.key === 'env'), JSON.stringify(sy));
});

test('the confirmation chat of an order reads it with the token of the order country', async () => {
  const prof = (await j(await admin('/assistant'))).profile;
  assert.equal((await admin('/assistant', { method: 'PUT', body: JSON.stringify({ ...prof, allPages: true }) })).status, 200);
  const mark = (await calls()).length;
  const r = await order(joPage.slug, joForm());
  assert.equal(r.status, 200);
  const o = await j(r);
  assert.ok(o.chat?.id, JSON.stringify(o));
  const read = (await since(mark)).filter((x) => x.path.startsWith(`/orders/${o.orderNumber}`));
  assert.ok(read.length && read.every((x) => x.key === tail(JO_TOKEN)), JSON.stringify(read));
  const d = db();
  const s = d.prepare('SELECT country FROM chat_sessions WHERE id=?').get(o.chat.id) as { country: string };
  d.close();
  assert.equal(s.country, 'JO');
  await waitFor(async () => (await mockThreads()).some((t) => t.sessionId === o.chat.id));
  assert.equal((await mockThreads()).find((t) => t.sessionId === o.chat.id).key, tail(JO_TOKEN));
  assert.equal((await admin('/assistant', { method: 'PUT', body: JSON.stringify({ ...prof, allPages: false }) })).status, 200);
});

test('lists follow the switcher: orders, carts, home and analytics are the country\'s own', async () => {
  const pagesOf = (orders: any[]) => [...new Set(orders.map((o) => o.page_id))];
  await useCountry('SY');
  const sy = await j(await admin('/orders'));
  assert.deepEqual(pagesOf(sy.orders), [syPage.id]);
  assert.ok((await j(await admin('/leads'))).leads.every((l: any) => l.page !== 'عسل'));
  const homeSy = await j(await admin('/home'));
  assert.equal(homeSy.counts.pages, 1);
  const anSy = await j(await admin('/analytics?days=7'));
  assert.ok(anSy.pages.every((p: any) => p.id === syPage.id));
  await useCountry('JO');
  const jo = await j(await admin('/orders'));
  assert.deepEqual(pagesOf(jo.orders), [joPage.id]);
  assert.equal((await j(await admin('/leads'))).leads.filter((l: any) => l.page === 'عسل').length, 1);
  const homeJo = await j(await admin('/home'));
  assert.equal(homeJo.counts.pages, 1); assert.equal(homeJo.oms, true, 'Jordan\'s key answers the health door');
  assert.ok((await j(await admin('/notifications'))).items.every((n: any) => !String(n.sub).includes('مصباح')));
  // The products screen, the chats log: Jordan's. What the owner writes about a product stays shared (keyed by its id).
  assert.ok((await j(await admin('/product-info'))).products.every((p: any) => p.country === 'JO'));
  assert.ok((await j(await admin('/chats'))).chats.every((ch: any) => ch.page !== 'مصباح'));
  await useCountry('SY');
  assert.deepEqual((await j(await admin('/product-info'))).products.map((p: any) => p.id), ['prod-lamp']);
  assert.ok((await j(await admin('/chats'))).chats.every((ch: any) => ch.page !== 'عسل'));
  // 23/11 (stores): pixels are each store's own now — their page picker lists the store's pages only (stores.test.ts).
  assert.equal((await j(await admin('/pixels'))).pages.length, 1, 'the page picker lists the store\'s own pages');
});

test('a queued order of one country is retried with that country\'s token', async () => {
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: true }) });
  const r = await order(joPage.slug, joForm());
  assert.equal(r.status, 202);
  const count = (await mockOrders()).length;
  const mark = (await calls()).length;
  await fetch(`${MOCK}/__mock/down`, { method: 'POST', body: JSON.stringify({ down: false }) });
  await waitFor(async () => (await mockOrders()).length === count + 1, 15000);
  const posts = (await since(mark)).filter((x) => x.method === 'POST' && x.path === '/orders');
  assert.ok(posts.length && posts.every((x) => x.key === tail(JO_TOKEN)), JSON.stringify(posts));
});

/** A conversation of a page, written straight into the database (the chat itself needs a model). */
function chatOn(page: { id: string }, country: string): string {
  const id = randomUUID(), now = Date.now();
  const d = db();
  d.prepare(`INSERT INTO chat_sessions(id,workspace_id,page_id,order_id,order_number,state,order_json,created_at,updated_at,expires_at,mode,country) VALUES(?,(SELECT workspace_id FROM pages WHERE id=?),?,'',?,'ACTIVE','{}',?,?,?,'intake',?)`)
    .run(id, page.id, page.id, `draft-${id}`, now, now, now + 864e5, country);
  d.prepare(`INSERT INTO chat_messages(session_id,role,api,shown,at) VALUES(?,'user','{}','مرحبا',?)`).run(id, now);
  d.close();
  return id;
}
const line = (id: string, text: string) => { const d = db(); d.prepare(`INSERT INTO chat_messages(session_id,role,api,shown,at) VALUES(?,'user','{}',?,?)`).run(id, text, Date.now()); d.prepare('UPDATE chat_sessions SET updated_at=? WHERE id=?').run(Date.now(), id); d.close(); };
const staffLines = (id: string) => { const d = db(); const n = (d.prepare(`SELECT COUNT(*) n FROM chat_messages WHERE session_id=? AND author='staff' AND shown IS NOT NULL`).get(id) as { n: number }).n; d.close(); return n; };

test('chats: each conversation is relayed with its country\'s token, and staff replies are read per country key', async () => {
  const joChat = chatOn(joPage, 'JO');
  await waitFor(async () => (await mockThreads()).some((t) => t.sessionId === joChat));
  const t = (await mockThreads()).find((x) => x.sessionId === joChat);
  assert.equal(t.key, tail(JO_TOKEN), 'the Jordan conversation went with Jordan\'s token');
  assert.equal(t.country, 'JO');
  // The OMS reads Jordan's updates only with Jordan's key; Syria's key is asked too, for Syria's.
  const mark = (await calls()).length;
  await waitFor(async () => { const u = (await since(mark)).filter((x) => x.path === '/chat/updates'); return u.some((x) => x.key === tail(JO_TOKEN)) && u.some((x) => x.key === 'env'); });
  await fetch(`${MOCK}/__mock/chat/reply`, { method: 'POST', body: JSON.stringify({ sessionId: joChat, text: 'أهلا من فريق الأردن' }) });
  await waitFor(async () => staffLines(joChat) === 1);
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(staffLines(joChat), 1, 'applied once, though the every-country key sees it too');
});

test('replacing a country\'s token: threads the old every-country key opened go on with it; new ones use the new key', async () => {
  const oldChat = chatOn(syPage, 'SY');
  await waitFor(async () => (await mockThreads()).some((t) => t.sessionId === oldChat));
  assert.equal((await mockThreads()).find((t) => t.sessionId === oldChat).key, 'env');
  // Syria now gets a key bound to Syria (checked with the OMS: there are two countries).
  assert.equal((await admin('/settings/oms-token', { method: 'PUT', body: JSON.stringify({ country: 'SY', token: JO_TOKEN }) })).status, 400, 'Jordan\'s key is not Syria\'s');
  const saved = await admin('/settings/oms-token', { method: 'PUT', body: JSON.stringify({ country: 'SY', token: SY_BOUND }) });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(await j(saved), { set: true, source: 'settings', envSet: true, last4: SY_BOUND.slice(-4) });
  // A new line in the old thread: still relayed (the bound key cannot see it), with the key that opened it.
  const relays = (await mockThreads()).find((t) => t.sessionId === oldChat).relays;
  line(oldChat, 'سؤال تاني');
  await waitFor(async () => (await mockThreads()).find((t) => t.sessionId === oldChat).relays > relays);
  // The staff answer in that old thread still reaches the customer: the retired key keeps reading it.
  await fetch(`${MOCK}/__mock/chat/reply`, { method: 'POST', body: JSON.stringify({ sessionId: oldChat, text: 'ردّ على المحادثة القديمة' }) });
  await waitFor(async () => staffLines(oldChat) === 1);
  // A new Syrian conversation and a new Syrian order go with the new Syrian key.
  const newChat = chatOn(syPage, 'SY');
  await waitFor(async () => (await mockThreads()).some((t) => t.sessionId === newChat));
  assert.equal((await mockThreads()).find((t) => t.sessionId === newChat).key, tail(SY_BOUND));
  const mark = (await calls()).length;
  assert.equal((await order(syPage.slug, syForm())).status, 200);
  const sy = (await since(mark)).filter((x) => !x.path.startsWith('/chat/') && x.path !== '/health');
  assert.ok(sy.length && sy.every((x) => x.key === tail(SY_BOUND)), JSON.stringify(sy));
});

test('a country with pages cannot be removed; an empty one can, with its token', async () => {
  assert.equal((await admin('/countries/JO', { method: 'DELETE' })).status, 400);
  const IQ = sysToken(); await mint(IQ, 'IQ');
  assert.equal((await admin('/countries', { method: 'POST', body: JSON.stringify({ country: 'IQ', token: IQ }) })).status, 200, 'a key with no products yet: the owner chose the country');
  assert.equal((await admin('/countries/IQ', { method: 'DELETE' })).status, 200);
  const d = db();
  const left = d.prepare(`SELECT name FROM app_secrets WHERE name='oms_api_token:IQ'`).get();
  d.close();
  assert.equal(left, undefined);
  assert.deepEqual((await j(await admin('/me'))).countries.map((c: any) => c.code), ['SY', 'JO']);
});

test('migration: an install from before countries keeps working exactly as before, as Syria, on its saved token', async () => {
  const dirB = mkdtempSync(join(tmpdir(), 'zpc-b-'));
  const BASE_B = `http://localhost:${PORT_B}`;
  const OLD = sysToken(); await mint(OLD, null);
  const start = () => { const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], { env: { ...env, PORT: String(PORT_B), PUBLIC_BASE_URL: BASE_B, DATA_DIR: dirB, OMS_API_KEY: '' }, stdio: 'inherit' }); procs.push(p); return p; };
  let p = start();
  try {
    await waitFor(async () => (await fetch(`${BASE_B}/health`)).ok, 15000);
    let ck = await login(BASE_B);
    assert.equal((await admin('/settings/oms-token', { method: 'PUT', body: JSON.stringify({ token: OLD }) }, BASE_B, ck)).status, 200);
    const lamp = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'مصباح', productId: 'prod-lamp', structure: 'offer-first', design: 'cod-clean' }) }, BASE_B, ck));
    const honey = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }, BASE_B, ck));
    for (const pg of [lamp, honey]) assert.equal((await admin(`/pages/${pg.id}/publish`, { method: 'POST' }, BASE_B, ck)).status, 200);
    assert.equal((await order(lamp.slug, syForm(), BASE_B)).status, 200);
    p.kill(); await new Promise((r) => setTimeout(r, 500));
    // Back to how a database from before countries looks: no countries, nothing stamped, the one token under its old name.
    const d = new DatabaseSync(join(dirB, 'zaki-pages.db'));
    d.exec(`PRAGMA busy_timeout=5000; DELETE FROM countries; UPDATE pages SET country=''; UPDATE leads SET country=''; UPDATE chat_sessions SET country=''; UPDATE users SET country='';
      UPDATE app_secrets SET name='oms_api_token' WHERE name='oms_api_token:SY'; UPDATE orders SET oms_key=NULL;`);
    d.close();
    p = start();
    await waitFor(async () => (await fetch(`${BASE_B}/health`)).ok, 15000);
    ck = await login(BASE_B);
    const me = await j(await admin('/me', {}, BASE_B, ck));
    assert.equal(me.country, 'SY'); assert.deepEqual(me.countries.map((c: any) => c.code), ['SY']);
    assert.deepEqual((await j(await admin('/pages', {}, BASE_B, ck))).pages.map((x: any) => x.country).sort(), ['SY', 'SY'], 'every page is Syria\'s');
    assert.deepEqual(await j(await admin('/settings/oms-token', {}, BASE_B, ck)), { set: true, source: 'settings', envSet: false, last4: OLD.slice(-4) }, 'the saved token is Syria\'s');
    const d2 = new DatabaseSync(join(dirB, 'zaki-pages.db'));
    const names = (d2.prepare(`SELECT name FROM app_secrets WHERE name LIKE 'oms_api_token%'`).all() as { name: string }[]).map((r) => r.name);
    d2.close();
    assert.deepEqual(names, ['oms_api_token:SY']);
    // Both pages sell as before (the Jordanian product too: no other country claims it), on the old token.
    const mark = (await calls()).length;
    assert.equal((await order(lamp.slug, syForm(), BASE_B)).status, 200);
    assert.equal((await order(honey.slug, joForm(), BASE_B)).status, 200);
    const used = (await since(mark)).filter((x) => !x.path.startsWith('/chat/') && x.path !== '/health');
    assert.ok(used.length && used.every((x) => x.key === tail(OLD)), JSON.stringify(used));
  } finally { p.kill(); try { rmSync(dirB, { recursive: true, force: true }); } catch { /* windows locks */ } }
});
