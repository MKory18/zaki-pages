// GET /api/v1/catalog («رَدّ»'s call agent), end to end against a real server and the mock OMS: a catalog.read system
// token reads the products that sell, with their offers as the OMS prices them; never a hidden or ended offer, never an
// archived product, never a customer; a command.read token is refused, and a catalog token cannot open the other doors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4981, OMS = 4982;
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`;
const dir = mkdtempSync(join(tmpdir(), 'zp-cat-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: 'k'.repeat(32), OMS_API_SECRET: 's'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', ZP_LEAD_QUIET_MS: '600000', ZP_JOB_MS: '300', TRUST_PROXY: 'true',
  AI_API_KEY: '', META_GRAPH_BASE: 'http://localhost:1', TELEGRAM_API_BASE: 'http://localhost:1',
};
const procs: ChildProcess[] = [];
let cookie = '';
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie, ...(init.headers ?? {}) } });
const v1 = (path: string, token: string) => fetch(`${BASE}/api/v1${path}`, { headers: { authorization: `Bearer ${token}` } });

async function waitFor(fn: () => Promise<boolean>, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}

before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok);
  await waitFor(async () => (await fetch(`${MOCK}/__mock/orders`)).ok);
  const r = await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) });
  cookie = r.headers.get('set-cookie')!.split(';')[0];
});
after(() => { procs.forEach((p) => p.kill()); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

const mint = async (scopes: string[]) => {
  const r = await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'رَدّ', scopes }) });
  assert.equal(r.status, 200);
  return (await j(r)).token as string;
};

test('the settings screen offers the catalog permission', async () => {
  const v = await j(await admin('/system-tokens'));
  assert.ok(v.scopes.some((s: { id: string }) => s.id === 'catalog.read'));
});

test('a catalog.read token reads what sells: offers as the OMS prices them, no hidden, ended or archived thing, no customer', async () => {
  const token = await mint(['catalog.read']);
  const r = await v1('/catalog', token);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const c = await j(r);
  assert.equal(c.partial, false);
  assert.ok(Array.isArray(c.stores) && c.stores.length >= 1);
  const ids = c.products.map((p: { id: string }) => p.id);
  assert.ok(ids.includes('prod-honey') && ids.includes('prod-lamp'), ids.join());
  assert.ok(!ids.includes('prod-archived'), 'an archived product is never listed');
  assert.equal(new Set(ids).size, ids.length, 'each product once');

  const honey = c.products.find((p: { id: string }) => p.id === 'prod-honey');
  assert.equal(honey.currency, 'JOD');
  assert.equal(honey.price, 15);
  assert.equal(honey.in_stock, true);
  const names = honey.offers.map((o: { name: string }) => o.name);
  assert.ok(!names.includes('2 + 1 مجاناً'), 'a hidden offer never leaves');
  const two = honey.offers.find((o: { name: string }) => o.name === 'عبوتان');
  assert.deepEqual({ pieces: two.pieces, price: two.price, list_price: two.list_price, delivery_included: two.delivery_included, default: two.default },
    { pieces: 2, price: 22, list_price: 25, delivery_included: true, default: true });
  assert.ok(typeof two.ends_at === 'string' && Date.parse(two.ends_at) > Date.now());

  const lamp = c.products.find((p: { id: string }) => p.id === 'prod-lamp');
  assert.equal(lamp.in_stock, null, 'no stock count → null');
  assert.deepEqual(lamp.offers.map((o: { price: number; list_price: number | null }) => [o.price, o.list_price]), [[185000, null], [340000, null]]);

  const text = JSON.stringify(c);
  for (const k of ['phone', 'address', 'customer', 'order_number', 'hidden', 'token']) assert.ok(!text.includes(`"${k}"`), `no ${k} key`);
});

test('the owner\'s own product facts ride along', async () => {
  const saved = await admin('/product-info/prod-honey', { method: 'PUT', body: JSON.stringify({ shipping: 'التوصيل خلال يومين', faq: [{ q: 'أصلي؟', a: 'إي، من المنحل مباشرة' }] }) });
  assert.ok(saved.ok, `${saved.status} ${await saved.clone().text()}`);
  const token = await mint(['catalog.read']);
  const honey = (await j(await v1('/catalog', token))).products.find((p: { id: string }) => p.id === 'prod-honey');
  assert.equal(honey.info?.shipping, 'التوصيل خلال يومين');
});

test('tokens keep to their doors: command.read cannot read the catalog, catalog.read cannot read the rest', async () => {
  const cmd = await mint(['command.read']);
  const r = await v1('/catalog', cmd);
  assert.equal(r.status, 403);
  assert.equal((await j(r)).error.code, 'SCOPE_MISSING');
  const cat = await mint(['catalog.read']);
  for (const p of ['/orders', '/analytics/daily', '/leads/count', '/command/snapshot?from=2026-12-01&to=2026-12-02']) assert.equal((await v1(p, cat)).status, 403, p);
  assert.equal((await v1('/catalog', 'zpk_' + 'a'.repeat(43))).status, 401);
  assert.equal((await fetch(`${BASE}/api/v1/catalog`)).status, 401);
});
