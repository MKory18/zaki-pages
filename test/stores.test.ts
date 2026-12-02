// Several independent stores in one country, like the OMS: each store has its own OMS token, pages, pixels and custom
// conversions, assistant, orders and numbers; the currency is the OMS's, by the store's country.
// End to end against a real server process and the mock OMS, whose system tokens may be bound to one store.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';

const PORT = 4941, OMS = 4942, TG = 4943;
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`;
const dir = mkdtempSync(join(tmpdir(), 'zps-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: 'k'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', ZP_LEAD_QUIET_MS: '0', ZP_JOB_MS: '300', TRUST_PROXY: 'true',
  ZP_CHAT_PULL_MS: '300', AI_API_KEY: 'zk-unused-model-key', AI_BASE_URL: 'http://127.0.0.1:9/v1', TELEGRAM_API_BASE: `http://localhost:${TG}`,
};
/** Telegram, as far as the bot card and the outbox use it: every call is kept for the tests. */
const tgCalls: { method: string; body: any }[] = [];
const tg = createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => {
    const method = String(req.url).split('/').pop() ?? '';
    tgCalls.push({ method, body: JSON.parse(b || '{}') });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result: method === 'getMe' ? { username: 'store_bot' } : { message_id: 1 } }));
  });
});
const procs: ChildProcess[] = [];
let cookie = '';
let ipN = 0;
const ip = () => ({ 'x-forwarded-for': `10.9.${Math.floor(++ipN / 250)}.${ipN % 250}` });
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}, ck = cookie) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie: ck, ...(init.headers ?? {}) } });
const sysToken = () => `zk1_${randomBytes(32).toString('base64url')}`;
const tail = (t: string) => t.slice(-6);
const mint = (token: string, country: string, store?: string) => fetch(`${MOCK}/__mock/tokens`, { method: 'POST', body: JSON.stringify({ add: token, country, ...(store ? { store } : {}) }) });
const calls = async () => (await j(await fetch(`${MOCK}/__mock/calls`))).calls as { key: string; method: string; path: string }[];
const since = async (mark: number) => (await calls()).slice(mark);
async function waitFor(fn: () => Promise<boolean>, ms = 10000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}
const login = async (email = 'o@x.co') => (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ip() }, body: JSON.stringify({ email, password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
const put = (path: string, body: object) => admin(path, { method: 'PUT', body: JSON.stringify(body) });
const post = (path: string, body: object) => admin(path, { method: 'POST', body: JSON.stringify(body) });
const order = (slug: string, over: object) => fetch(`${BASE}/lp-api/order/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ip() }, body: JSON.stringify({ full_name: 'أحمد علي', alt_phone: '', address: 'شارع المدينة 5', notes: '', website: '', ms: 5000, variant: 'a', attr: {}, ...over }) });
const joForm = (offerId: string) => ({ phone: `079${String(Math.floor(1e6 + Math.random() * 8e6))}`, city: 'عمّان', offerId });
const db = () => { const d = new DatabaseSync(join(dir, 'zaki-pages.db')); d.exec('PRAGMA busy_timeout=5000'); return d; };

before(async () => {
  await new Promise<void>((r) => tg.listen(TG, r));
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok && (await fetch(`${MOCK}/__mock/orders`)).ok, 15000);
  cookie = await login();
});
after(() => { tg.close(); procs.forEach((p) => p.kill()); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

const JO_TOKEN = sysToken(), FASHION_TOKEN = sysToken(), SY_BOUND = sysToken();
let fashion = '';
let honeyPage = { id: '', slug: '' }, shirtPage = { id: '', slug: '' };

test('one store per country: an install that never adds a store has each country\'s main store, under the country\'s code', async () => {
  const me = await j(await admin('/me'));
  assert.equal(me.store, 'SY');
  assert.deepEqual(me.stores.map((s: any) => [s.id, s.main]), [['SY', true]]);
  // The country's only store takes the name of the only OMS store of that country its key reaches — the key from the
  // environment reaches every country's, and Syria has one.
  await admin('/settings/oms-tokens');
  assert.deepEqual((await j(await admin('/me'))).stores, [{ id: 'SY', name: 'متجر سوريا', main: true }]);
  await mint(JO_TOKEN, 'JO'); await mint(FASHION_TOKEN, 'JO', 'st-jo-fashion'); await mint(SY_BOUND, 'SY');
  assert.equal((await post('/countries', { country: 'JO', token: JO_TOKEN })).status, 200);
  // The token saved for the country is its main store's, under the same name as before stores.
  const d = db();
  const names = (d.prepare(`SELECT name FROM app_secrets WHERE name LIKE 'oms_api_token:%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
  const stores = d.prepare('SELECT id, country FROM stores ORDER BY id').all() as { id: string; country: string }[];
  d.close();
  assert.deepEqual(names, ['oms_api_token:JO']);
  assert.deepEqual(stores.map((s) => [s.id, s.country]), [['JO', 'JO'], ['SY', 'SY']]);
  assert.equal((await put('/me/country', { country: 'JO' })).status, 200);
  const c = await j(await post('/pages', { name: 'عسل', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }));
  assert.equal((await post(`/pages/${c.id}/publish`, {})).status, 200);
  honeyPage = { id: c.id, slug: c.slug };
  const pages = (await j(await admin('/pages'))).pages;
  assert.deepEqual(pages.map((p: any) => [p.id, p.country, p.store]), [[honeyPage.id, 'JO', 'JO']]);
});

test('adding a store: a name and its own token; another store\'s token, another country\'s, or a taken name are refused', async () => {
  const add = (body: object) => post('/stores', body);
  const reused = await add({ country: 'JO', name: 'متجر الأزياء', token: JO_TOKEN });
  assert.equal(reused.status, 400, 'the main store\'s token is the main store\'s');
  assert.ok(!(await j(reused)).error.includes(JO_TOKEN.slice(-8)), 'never the token');
  const syrian = await add({ country: 'JO', name: 'متجر الأزياء', token: SY_BOUND });
  assert.equal(syrian.status, 400); assert.match((await j(syrian)).error, /سوريا/);
  assert.equal((await add({ country: 'IQ', name: 'متجر', token: FASHION_TOKEN })).status, 400, 'a country the install does not sell in');
  assert.equal((await add({ country: 'JO', name: 'م', token: FASHION_TOKEN })).status, 400, 'a name too short');
  const ok = await add({ country: 'JO', name: 'متجر الأزياء', token: FASHION_TOKEN });
  assert.equal(ok.status, 200, await ok.clone().text());
  fashion = (await j(ok)).store.id;
  assert.match(fashion, /^st_[a-z0-9]{10}$/);
  assert.equal((await add({ country: 'JO', name: 'متجر الأزياء', token: sysToken() })).status, 409, 'a name taken in that country');
  const list = await j(await admin('/settings/oms-tokens'));
  const jo = list.countries.find((c: any) => c.country === 'JO');
  assert.deepEqual(jo.stores.map((s: any) => [s.storeName, s.main, s.source, s.last4]), [['المتجر الرئيسي', true, 'settings', JO_TOKEN.slice(-4)], ['متجر الأزياء', false, 'settings', FASHION_TOKEN.slice(-4)]]);
  assert.ok(!JSON.stringify(list).includes(FASHION_TOKEN.slice(0, 12)), 'only the last 4');
  // Only the owner adds a store.
  assert.equal((await post('/users', { email: 'ed2@x.co', password: 'password-1234', role: 'editor' })).status, 200);
  const ed = await login('ed2@x.co');
  assert.equal((await admin('/stores', { method: 'POST', body: JSON.stringify({ country: 'JO', name: 'متجر', token: sysToken() }) }, ed)).status, 403);
});

test('the store switcher: products, pages and a new page are the store\'s own, and the currency is the country\'s', async () => {
  const me = await j(await admin('/me'));
  assert.deepEqual(me.stores.map((s: any) => s.name), ['المتجر الرئيسي', 'متجر الأزياء']);
  assert.equal((await put('/me/store', { store: 'st_nonexistent' })).status, 400);
  const switched = await j(await put('/me/store', { store: fashion }));
  assert.equal(switched.store, fashion); assert.equal(switched.country, 'JO');
  const products = (await j(await admin('/products'))).products;
  assert.deepEqual(products.map((p: any) => [p.id, p.currency]), [['prod-shirt', 'JOD']], 'the store-bound key lists its store\'s products only, in dinars');
  assert.deepEqual((await j(await admin('/pages'))).pages, [], 'the main store\'s pages are not here');
  const c = await j(await post('/pages', { name: 'قميص', productId: 'prod-shirt', structure: 'offer-first', design: 'cod-clean' }));
  assert.equal((await post(`/pages/${c.id}/publish`, {})).status, 200);
  shirtPage = { id: c.id, slug: c.slug };
  assert.deepEqual((await j(await admin('/pages'))).pages.map((p: any) => [p.id, p.store]), [[shirtPage.id, fashion]]);
  await put('/me/store', { store: 'JO' });
  assert.deepEqual((await j(await admin('/pages'))).pages.map((p: any) => p.id), [honeyPage.id]);
  // A new country choice opens on that country's main store.
  await put('/me/country', { country: 'SY' });
  assert.equal((await j(await admin('/me'))).store, 'SY');
  await put('/me/store', { store: fashion });
  assert.equal((await j(await admin('/me'))).country, 'JO', 'choosing a store chooses its country');
});

test('a store\'s page never calls the OMS with another store\'s token', async () => {
  const mark = (await calls()).length;
  const html = await (await fetch(`${BASE}/lp/${shirtPage.slug}`)).text();
  assert.match(html, /قميص قطني/);
  const shirt = await j(await fetch(`${MOCK}/api/v1/landing/products/prod-shirt`, { headers: { authorization: `Bearer ${FASHION_TOKEN}` } }));
  const r = await order(shirtPage.slug, { ...joForm(shirt.offers[0].id), units: undefined });
  const body = await r.clone().text();
  assert.ok(r.status === 200 || r.status === 400, body);
  const used = (await since(mark)).filter((x) => !x.path.startsWith('/chat/') && x.path !== '/health');
  assert.ok(used.length >= 1 && used.every((x) => x.key === tail(FASHION_TOKEN)), `every call of the fashion page carries its token: ${JSON.stringify(used)}`);
  const mark2 = (await calls()).length;
  const honey = await order(honeyPage.slug, joForm('of-h2'));
  assert.equal(honey.status, 200, await honey.clone().text());
  assert.match((await j(honey)).orderNumber, /^JO-/);
  const main = (await since(mark2)).filter((x) => !x.path.startsWith('/chat/') && x.path !== '/health');
  assert.ok(main.length && main.every((x) => x.key === tail(JO_TOKEN)), JSON.stringify(main));
});

test('pixels: each store\'s own — a pixel added in one store loads on its pages only', async () => {
  await put('/me/store', { store: fashion });
  const px = await j(await post('/pixels', { platform: 'META', pixelId: '111122223333444', name: 'بكسل الأزياء' }));
  assert.equal(px.store, fashion);
  assert.deepEqual((await j(await admin('/pixels'))).pixels.map((p: any) => p.pixelId), ['111122223333444']);
  await put('/me/store', { store: 'JO' });
  const mainPx = await j(await post('/pixels', { platform: 'META', pixelId: '555566667777888', name: 'بكسل العسل' }));
  assert.equal(mainPx.store, 'JO');
  assert.deepEqual((await j(await admin('/pixels'))).pixels.map((p: any) => p.pixelId), ['555566667777888'], 'another store\'s pixel is not listed');
  const shirtHtml = await (await fetch(`${BASE}/lp/${shirtPage.slug}`)).text();
  const honeyHtml = await (await fetch(`${BASE}/lp/${honeyPage.slug}`)).text();
  assert.ok(shirtHtml.includes('111122223333444') && !shirtHtml.includes('555566667777888'), 'the fashion page loads its own pixel only');
  assert.ok(honeyHtml.includes('555566667777888') && !honeyHtml.includes('111122223333444'), 'the honey page loads its own pixel only');
  // A store's pixel is not moved to another store.
  assert.equal((await admin(`/pixels/${mainPx.id}`, { method: 'PATCH', body: JSON.stringify({ store: fashion }) })).status, 400);
});

test('a pixel from before stores fires on every store until the owner gives it to one', async () => {
  const d = db();
  d.prepare(`INSERT INTO pixels(id,workspace_id,platform,pixel_id,name,created_at,scope) VALUES('old-px',(SELECT id FROM workspaces LIMIT 1),'META','999988887777666','قديم',?, 'ALL')`).run(Date.now());
  d.close();
  // Renamed through the screen, which empties the served pages' cache as any pixel change does.
  assert.equal((await admin('/pixels/old-px', { method: 'PATCH', body: JSON.stringify({ name: 'قديم' }) })).status, 200);
  const both = [await (await fetch(`${BASE}/lp/${shirtPage.slug}?v=${Date.now()}`)).text(), await (await fetch(`${BASE}/lp/${honeyPage.slug}?v=${Date.now()}`)).text()];
  assert.ok(both.every((h) => h.includes('999988887777666')), 'every store, as before stores');
  const listed = (await j(await admin('/pixels'))).pixels.find((p: any) => p.id === 'old-px');
  assert.equal(listed.store, null);
  assert.equal((await admin('/pixels/old-px', { method: 'PATCH', body: JSON.stringify({ store: 'st_nonexistent' }) })).status, 400);
  assert.equal((await admin('/pixels/old-px', { method: 'PATCH', body: JSON.stringify({ store: 'JO' }) })).status, 200);
  const shirtHtml = await (await fetch(`${BASE}/lp/${shirtPage.slug}?v=${Date.now()}`)).text();
  assert.ok(!shirtHtml.includes('999988887777666'), 'given to the main store: no longer on the fashion store');
});

test('the assistant: each store may have its own; a store without one speaks with the general one', async () => {
  await put('/me/store', { store: fashion });
  const r = await j(await admin('/assistant'));
  assert.deepEqual(r.store, { name: 'متجر الأزياء', own: false });
  const general = r.profile.name;
  // Without «مساعد خاص» a save is the general assistant's; with it, the store's own.
  assert.equal((await put('/assistant', { ...r.profile, name: 'ليلى', own: true })).status, 200);
  const after = await j(await admin('/assistant'));
  assert.equal(after.profile.name, 'ليلى'); assert.equal(after.store.own, true);
  await put('/me/store', { store: 'JO' });
  assert.equal((await j(await admin('/assistant'))).profile.name, general, 'the main store keeps the general assistant');
  await put('/me/store', { store: fashion });
  assert.equal((await j(await admin('/assistant/own', { method: 'DELETE' }))).profile.name, general, 'its own off: the general one again');
});

test('removing a store: never one with pages, never a main store; an empty one goes with its token and pixels', async () => {
  assert.equal((await admin(`/stores/${fashion}`, { method: 'DELETE' })).status, 400, 'it has pages');
  assert.equal((await admin('/stores/JO', { method: 'DELETE' })).status, 400, 'the main store goes with its country');
  assert.equal((await admin(`/countries/JO`, { method: 'DELETE' })).status, 400);
  const extra = sysToken(); await mint(extra, 'JO', 'st-jo-extra');
  const s = (await j(await post('/stores', { country: 'JO', name: 'متجر مؤقت', token: extra }))).store.id;
  assert.equal((await admin(`/stores/${s}`, { method: 'PATCH', body: JSON.stringify({ name: 'متجر مؤقت ٢' }) })).status, 200);
  assert.equal((await admin(`/stores/${s}`, { method: 'DELETE' })).status, 200);
  const d = db();
  const left = d.prepare(`SELECT COUNT(*) n FROM app_secrets WHERE name=?`).get(`oms_api_token:${s}`) as { n: number };
  d.close();
  assert.equal(left.n, 0, 'its token went with it');
  assert.ok(!(await j(await admin('/me'))).stores.some((x: any) => x.id === s));
});

test('adding a store from the OMS list: the country\'s OMS stores with their currency, and only that store\'s own key links one', async () => {
  const list = await j(await admin('/oms-stores?country=JO'));
  // The fashion store, added by name with its own store's key, is tied to that OMS store and named as there.
  assert.deepEqual(list.stores.map((s: any) => [s.id, s.currency, s.linkedTo]), [['st-jo', 'JOD', null], ['st-jo-fashion', 'JOD', { id: fashion, name: 'متجر الأزياء' }]]);
  assert.equal((await admin('/oms-stores?country=IQ')).status, 400);
  // A key that sees the whole country is not one store's own key.
  const wide = sysToken(); await mint(wide, 'JO');
  const refused = await post('/stores', { country: 'JO', omsStoreId: 'st-jo', token: wide });
  assert.equal(refused.status, 400); assert.match((await j(refused)).error, /2/);
  // Another store's key is refused too.
  const other = sysToken(); await mint(other, 'JO', 'st-jo-fashion');
  assert.equal((await post('/stores', { country: 'JO', omsStoreId: 'st-jo', token: other })).status, 400);
  // Its own key: added, named as in the OMS, and shown as linked.
  const own = sysToken(); await mint(own, 'JO', 'st-jo');
  const ok = await post('/stores', { country: 'JO', omsStoreId: 'st-jo', token: own });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal((await j(ok)).store.name, 'متجر الأردن');
  const after = await j(await admin('/oms-stores?country=JO'));
  assert.equal(after.stores.find((s: any) => s.id === 'st-jo').linkedTo.name, 'متجر الأردن');
  assert.equal((await post('/stores', { country: 'JO', omsStoreId: 'st-jo', token: sysToken() })).status, 409, 'already linked');
});

test('telegram: each store has its own bot and group; an order goes to its own store\'s group and no other', async () => {
  const BOT = '123456789:AAHfakeTokenForTheStoreTestsOnly_01234567';
  await put('/me/store', { store: 'JO' });
  const jo = await j(await put('/telegram', { token: BOT, chatId: '-1001111111111', enabled: true }));
  assert.equal(jo.connected, true);
  assert.equal(jo.storeName, (await j(await admin('/me'))).stores.find((x: any) => x.id === 'JO').name, 'the card says whose bot it is');
  await put('/me/store', { store: fashion });
  assert.equal((await j(await admin('/telegram'))).connected, false, 'another store starts with no bot: it never borrows one');
  await put('/telegram', { token: BOT, chatId: '-1002222222222', enabled: true });
  await put('/me/store', { store: 'JO' });
  assert.equal((await j(await admin('/telegram'))).chatId, '-1001111111111', 'each store keeps its own group');
  const mark = tgCalls.length;
  const honey = await order(honeyPage.slug, joForm('of-h2'));
  assert.equal(honey.status, 200, await honey.clone().text());
  await waitFor(async () => tgCalls.slice(mark).some((x) => x.method === 'sendMessage'));
  await new Promise((r) => setTimeout(r, 700));
  const sent = tgCalls.slice(mark).filter((x) => x.method === 'sendMessage');
  assert.deepEqual(sent.map((x) => x.body.chat_id), ['-1001111111111'], 'the main store\'s order reached its own group only');
  // Disconnecting one store leaves the other's bot as it was.
  await put('/me/store', { store: fashion });
  assert.equal((await admin('/telegram', { method: 'DELETE' })).status, 200);
  await put('/me/store', { store: 'JO' });
  assert.equal((await j(await admin('/telegram'))).connected, true);
});
