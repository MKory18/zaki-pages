// GET /api/v1/command/snapshot («مركز القيادة»), end to end against a real server and the mock OMS:
// the contract shape, the numbers equal the analytics screen, no customer data, system tokens, rate limit, read-only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4971, OMS = 4972;
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`;
const dir = mkdtempSync(join(tmpdir(), 'zp-cmd-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: 'k'.repeat(32), OMS_API_SECRET: 's'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', ZP_LEAD_QUIET_MS: '600000', ZP_JOB_MS: '300', TRUST_PROXY: 'true',
  AI_API_KEY: '', META_GRAPH_BASE: 'http://localhost:1', TELEGRAM_API_BASE: 'http://localhost:1',
};
const procs: ChildProcess[] = [];
let cookie = '';
let ip = 0;
const ipHdr = () => ({ 'x-forwarded-for': `10.9.${Math.floor(++ip / 250)}.${ip % 250}` });
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}, ck = cookie) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie: ck, ...(init.headers ?? {}) } });
const snap = (qs: string, token: string, headers: Record<string, string> = {}) => fetch(`${BASE}/api/v1/command/snapshot${qs}`, { headers: { authorization: `Bearer ${token}`, ...headers } });
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function waitFor(fn: () => Promise<boolean>, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}

/** A writer beside the server, to back-date rows the HTTP surface can only create for today. */
async function sqlite() { const { DatabaseSync } = await import('node:sqlite'); const d = new DatabaseSync(join(dir, 'zaki-pages.db')); d.exec('PRAGMA busy_timeout=4000'); return d; }

before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok);
  await waitFor(async () => (await fetch(`${MOCK}/__mock/orders`)).ok);
  const r = await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) });
  cookie = r.headers.get('set-cookie')!.split(';')[0];
});
after(() => { procs.forEach((p) => p.kill()); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

// ── a minimal JSON-schema checker: enough for the contract's response_schema ──
const contract = JSON.parse(readFileSync('contracts/command-snapshot.v1.json', 'utf8'));
const DATE = /^\d{4}-\d{2}-\d{2}$/, DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
function check(v: any, s: any, path = '$'): string[] {
  const bad: string[] = [];
  if ('const' in s && v !== s.const) bad.push(`${path}: expected ${JSON.stringify(s.const)}, got ${JSON.stringify(v)}`);
  if (s.type) {
    const types = [].concat(s.type);
    const t = v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
    if (!types.some((x: string) => x === t || (x === 'number' && t === 'integer'))) { bad.push(`${path}: type ${t} is not ${types.join('|')}`); return bad; }
  }
  if (typeof v === 'string') {
    if (s.pattern && !new RegExp(s.pattern).test(v)) bad.push(`${path}: ${v} does not match ${s.pattern}`);
    if (s.minLength && v.length < s.minLength) bad.push(`${path}: too short`);
    if (s.format === 'date' && !(DATE.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v))) bad.push(`${path}: ${v} is not a date`);
    if (s.format === 'date-time' && !(DATETIME.test(v) && Number.isFinite(Date.parse(v)))) bad.push(`${path}: ${v} is not a date-time`);
  }
  if (typeof v === 'number' && s.minimum !== undefined && v < s.minimum) bad.push(`${path}: below ${s.minimum}`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => bad.push(...check(x, s.items, `${path}[${i}]`)));
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k of s.required ?? []) if (!(k in v)) bad.push(`${path}: missing ${k}`);
    if (s.additionalProperties === false) for (const k of Object.keys(v)) if (!(k in (s.properties ?? {}))) bad.push(`${path}: unexpected key ${k}`);
    for (const [k, sub] of Object.entries(s.properties ?? {})) if (k in v) bad.push(...check(v[k], sub, `${path}.${k}`));
  }
  return bad;
}

// ── fixtures ──
const NAME = 'سمير الحلبي', ADDRESS = 'شارع الجامعة بناية 12', NOTES = 'اتصل قبل ما توصل', CITY = 'عمّان';
const phones: string[] = [];
const newPhone = () => { const p = `079${String(Math.floor(1e6 + Math.random() * 8e6))}`; phones.push(p); return p; };
const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
const TODAY = day(0);
const pages: { honey: { id: string; slug: string }; bare: { id: string; slug: string } } = { honey: { id: '', slug: '' }, bare: { id: '', slug: '' } };
let token = '', tokenId = '';

const place = (slug: string, phone: string) => fetch(`${BASE}/lp-api/order/${slug}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() },
  body: JSON.stringify({ full_name: NAME, phone, alt_phone: '', address: ADDRESS, city: CITY, notes: NOTES, offerId: 'of-h2', website: '', ms: 5000, variant: 'a', attr: {} }),
});
const view = (pageId: string) => fetch(`${BASE}/lp-api/e`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ t: 'view', p: pageId, v: 'a', n: 1, u: 'facebook' }) });

test('fixtures: two pages (one with a product, one without), visits, orders, carts today and on earlier days', async () => {
  const mk = async (name: string, productId: string | null) => {
    const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name, productId, structure: 'offer-first', design: 'cod-clean' }) }));
    return { id: c.id as string, slug: c.slug as string };
  };
  pages.honey = await mk('عسل القيادة', 'prod-honey');
  assert.equal((await admin(`/pages/${pages.honey.id}/publish`, { method: 'POST' })).status, 200);
  // Pages refuses to publish a page with no product, so this one stays a draft: only its earlier days (below) carry numbers.
  pages.bare = await mk('صفحة بدون منتج', null);
  for (let i = 0; i < 3; i++) await view(pages.honey.id);
  for (let i = 0; i < 2; i++) assert.equal((await place(pages.honey.slug, newPhone())).status, 200);
  assert.equal((await fetch(`${BASE}/lp-api/lead/${pages.honey.slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ key: randomUUID(), name: NAME, phone: newPhone(), city: CITY }) })).status, 204);

  // Earlier days, which the browser surface cannot create: written straight into the tables the screen reads.
  const d = await sqlite();
  const stat = d.prepare(`INSERT INTO stats_daily(page_id,day,variant,views,views_server,ics,orders,revenue) VALUES(?,?,?,?,?,?,?,?)`);
  stat.run(pages.honey.id, day(-3), 'a', 40, 41, 9, 5, 100);
  stat.run(pages.honey.id, day(-3), 'b', 25, 25, 4, 2, 40);          // the other A/B variant of the same day: summed
  stat.run(pages.bare.id, day(-2), 'a', 7, 7, 0, 0, 0);
  stat.run(pages.bare.id, day(-5), 'a', 0, 0, 0, 0, 0);                // no activity at all: left out
  const lead = d.prepare(`INSERT INTO leads(id,workspace_id,page_id,session_key,name_enc,phone_enc,phone_hash,city,status,created_at,updated_at,recovered_at,country,store_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const ws = (d.prepare('SELECT workspace_id w FROM pages WHERE id=?').get(pages.honey.id) as any).w;
  const at = (offset: number) => Date.parse(`${day(offset)}T10:00:00Z`);
  lead.run(randomUUID(), ws, pages.honey.id, 'k1', 'enc', 'enc', 'h1', CITY, 'new', at(-3), at(-3), null, 'SY', 'SY');
  lead.run(randomUUID(), ws, pages.honey.id, 'k2', 'enc', 'enc', 'h2', CITY, 'closed', at(-3), at(-3), at(-3) + 3600_000, 'SY', 'SY'); // recovered
  lead.run(randomUUID(), ws, pages.bare.id, 'k3', 'enc', 'enc', 'h3', CITY, 'new', at(-4), at(-4), null, 'SY', 'SY');                    // a day with carts and no stats row
  d.close();
});

test('owner mints a token on the settings screen: shown once, listed only by its last 4, a publisher is refused', async () => {
  const bad = await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: '' }) });
  assert.equal(bad.status, 400);
  for (const body of [{ name: 'x', days: 0 }, { name: 'x', days: 366 }, { name: 'x', days: 1.5 }, { name: 'x', scopes: ['orders.read'] }, { name: 'x', scopes: [] }]) {
    assert.equal((await admin('/system-tokens', { method: 'POST', body: JSON.stringify(body) })).status, 400, JSON.stringify(body));
  }
  const r = await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'مركز القيادة' }) });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const made = await j(r);
  token = made.token; tokenId = made.id;
  assert.match(token, /^zpk_[A-Za-z0-9_-]{43}$/);
  assert.equal(made.tokens[0].last4, token.slice(-4));
  assert.deepEqual(made.tokens[0].scopes, ['command.read']);
  assert.equal(made.tokens[0].status, 'active');
  const listed = await (await admin('/system-tokens')).text();
  assert.ok(!listed.includes(token) && !listed.includes(sha(token)) && !/token_hash|"token"/.test(listed), 'the list carries no token and no hash');
  assert.ok(Math.abs(made.tokens[0].expiresAt - (Date.now() + 90 * 864e5)) < 60_000, 'default expiry is 90 days');

  assert.equal((await admin('/users', { method: 'POST', body: JSON.stringify({ email: 'p@x.co', password: 'password-1234', role: 'publisher', name: 'ناشر' }) })).status, 200);
  const other = (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ email: 'p@x.co', password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
  assert.equal((await admin('/system-tokens', {}, other)).status, 403);
  assert.equal((await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'x' }) }, other)).status, 403);
  assert.equal((await admin(`/system-tokens/${tokenId}/revoke`, { method: 'POST' }, other)).status, 403);
});

// ── the contract ──
const WEEK = `?from=${day(-6)}&to=${TODAY}`;

test('contract: the response matches contracts/command-snapshot.v1.json exactly, and its example does too', async () => {
  assert.deepEqual(check(contract.example, contract.response_schema), [], 'the contract’s own example');
  const r = await snap(WEEK, token);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(r.headers.get('x-request-id') ?? '', /^zp_/);
  const body = await j(r);
  assert.deepEqual(check(body, contract.response_schema), []);
  assert.equal(body.system, 'pages');
  assert.equal(body.version, 'v1');
  assert.deepEqual(body.range, { from: day(-6), to: TODAY });
  assert.deepEqual(Object.keys(body), ['system', 'version', 'generated_at', 'range', 'data']);
  assert.deepEqual(Object.keys(body.data), ['pages_daily']);
  assert.ok(Math.abs(Date.parse(body.generated_at) - Date.now()) < 60_000);
  assert.ok(body.data.pages_daily.length >= 4);
});

test('rows: per UTC day × page, variants summed, empty days left out, a page with no product has product null, sorted', async () => {
  const rows = (await j(await snap(WEEK, token))).data.pages_daily as any[];
  const find = (date: string, page: string) => rows.find((r) => r.date === date && r.page === page);
  assert.deepEqual(find(day(-3), pages.honey.id), { date: day(-3), country: 'SY', product: 'prod-honey', page: pages.honey.id, visits: 65, orders: 7, abandoned_carts: 2, recovered: 1 });
  assert.deepEqual(find(day(-2), pages.bare.id), { date: day(-2), country: 'SY', product: null, page: pages.bare.id, visits: 7, orders: 0, abandoned_carts: 0, recovered: 0 });
  assert.deepEqual(find(day(-4), pages.bare.id), { date: day(-4), country: 'SY', product: null, page: pages.bare.id, visits: 0, orders: 0, abandoned_carts: 1, recovered: 0 });
  assert.equal(find(day(-5), pages.bare.id), undefined, 'a day with nothing counted is omitted');
  const t = find(TODAY, pages.honey.id);
  assert.equal(t.orders, 2); assert.equal(t.abandoned_carts, 1); assert.equal(t.recovered, 0); assert.ok(t.visits >= 1);
  assert.ok(rows.every((r) => r.recovered <= r.abandoned_carts));
  const keys = rows.map((r) => `${r.date}|${r.country}|${r.page}`);
  assert.deepEqual(keys, [...keys].sort(), 'sorted by date, country, page');
  // A narrower window returns only its own days; days outside are never mixed in.
  const one = (await j(await snap(`?from=${day(-3)}&to=${day(-3)}`, token))).data.pages_daily as any[];
  assert.ok(one.length === 1 && one[0].date === day(-3));
  const none = (await j(await snap(`?from=${day(-40)}&to=${day(-30)}`, token))).data.pages_daily;
  assert.deepEqual(none, []);
});

test('numbers equal the analytics screen for the same range (visits, orders, abandoned carts), in total and per page', async () => {
  for (const days of [7, 30]) {
    const screen = await j(await admin(`/analytics?days=${days}`));
    const from = day(-(days - 1));
    const rows = (await j(await snap(`?from=${from}&to=${TODAY}`, token))).data.pages_daily as any[];
    const sum = (k: string, f: (r: any) => boolean = () => true) => rows.filter(f).reduce((n, r) => n + r[k], 0);
    assert.equal(sum('visits'), Number(screen.totals.views), `visits, ${days} days`);
    assert.equal(sum('orders'), Number(screen.totals.orders), `orders, ${days} days`);
    assert.equal(sum('abandoned_carts'), Number(screen.leads), `abandoned carts, ${days} days`);
    // The screen's per-day series, day by day.
    for (const s of screen.series) {
      assert.equal(sum('visits', (r) => r.date === s.day), Number(s.views), `visits on ${s.day}`);
      assert.equal(sum('orders', (r) => r.date === s.day), Number(s.orders), `orders on ${s.day}`);
    }
    // …and the screen's per-page table.
    for (const p of screen.pages) {
      assert.equal(sum('visits', (r) => r.page === p.id), Number(p.views), `visits of ${p.name}`);
      assert.equal(sum('orders', (r) => r.page === p.id), Number(p.orders), `orders of ${p.name}`);
    }
  }
});

// ── no customer, ever ──
test('no PII: every key is on the allow-list at every level, and no customer value appears anywhere in the body', async () => {
  const body = await (await snap(`?from=${day(-30)}&to=${TODAY}`, token)).text();
  const parsed = JSON.parse(body);
  const ROW = contract.response_schema.properties.data.properties.pages_daily.items.required as string[];
  assert.deepEqual([...ROW].sort(), ['abandoned_carts', 'country', 'date', 'orders', 'page', 'product', 'recovered', 'visits']);
  assert.deepEqual(Object.keys(parsed.range).sort(), ['from', 'to']);
  for (const r of parsed.data.pages_daily) assert.deepEqual(Object.keys(r).sort(), [...ROW].sort());
  for (const secret of [NAME, ADDRESS, NOTES, CITY, 'سمير', ...phones, ...phones.map((p) => p.slice(1)), ...phones.map((p) => `962${p.slice(1)}`)]) assert.ok(!body.includes(secret), `leaked ${secret}`);
  for (const key of ['full_name', 'name', 'phone', 'alt_phone', 'address', 'notes', 'city', '"ip"', 'user_agent', 'ua', 'match', 'payload', 'visitor', 'email', 'session', 'attribution', 'fbclid', 'revenue', 'total', 'currency']) {
    assert.ok(!new RegExp(`"${key.replace(/"/g, '')}"`).test(body), `key ${key}`);
  }
});

test('no PII: a row is built field by field, so extra columns from a query can never leave', () => {
  // The module under test, run in a process of its own on a database of its own (db.ts opens DATA_DIR on import).
  const own = mkdtempSync(join(tmpdir(), 'zp-cmd-unit-'));
  const script = `
    const { toRow, PAGES_DAILY_KEYS } = await import('./src/server/command-snapshot.ts');
    const stuffed = { date: '2026-12-01', country: 'JO', product: 'p1', page: 'pg1', visits: 3, orders: 1, abandoned_carts: 2, recovered: 1,
      full_name: ${JSON.stringify(NAME)}, phone: '0791234567', phone_hash: 'abc', name_enc: 'x', phone_enc: 'y', address: ${JSON.stringify(ADDRESS)}, city: ${JSON.stringify(CITY)}, notes: ${JSON.stringify(NOTES)},
      ip: '1.2.3.4', user_agent: 'UA', email: 'a@b.c', payload: '{}', match: '{}' };
    const loose = toRow({ date: '2026-12-01', country: 'JO', product: '', page: 'p', visits: null, orders: undefined, abandoned_carts: 'x', recovered: 2 });
    console.log(JSON.stringify({ keys: PAGES_DAILY_KEYS, out: toRow(stuffed), loose }));
    process.exit(0);`;
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { env: { ...env, DATA_DIR: own, PORT: '1' }, encoding: 'utf8', timeout: 30_000 });
  try { rmSync(own, { recursive: true, force: true }); } catch { /* windows locks */ }
  assert.equal(r.status, 0, r.stderr);
  const { keys, out, loose } = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.deepEqual(Object.keys(out), keys);
  assert.deepEqual(keys, ['date', 'country', 'product', 'page', 'visits', 'orders', 'abandoned_carts', 'recovered']);
  assert.ok(!JSON.stringify(out).includes(NAME) && !JSON.stringify(out).includes('0791234567'));
  // Numbers are numbers, an empty product is null, never an invented value.
  assert.deepEqual(loose, { date: '2026-12-01', country: 'JO', product: null, page: 'p', visits: 0, orders: 0, abandoned_carts: 0, recovered: 2 });
});

test('no PII: the module never names a customer column', () => {
  const src = readFileSync('src/server/command-snapshot.ts', 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  for (const col of ['name_enc', 'phone_enc', 'phone_hash', 'l.city', 'payload', 'match', 'attribution', 'session_key', 'visitor', 'full_name', 'address', 'notes', 'ip\\b']) {
    assert.ok(!new RegExp(col).test(src), `command-snapshot.ts reads ${col}`);
  }
});

// ── who may call ──
test('auth: no token, a wrong one, a token in the URL, and the wrong family are all refused in the envelope', async () => {
  const noTok = await fetch(`${BASE}/api/v1/command/snapshot${WEEK}`);
  assert.equal(noTok.status, 401);
  assert.equal((await j(noTok)).error.code, 'TOKEN_MISSING');
  const wrong = await snap(WEEK, `zpk_${randomBytes(32).toString('base64url')}`);
  assert.equal(wrong.status, 401);
  const w = await j(wrong);
  assert.equal(w.error.code, 'TOKEN_INVALID'); assert.ok(w.request_id);
  assert.equal((await snap(WEEK, 'zpk_short')).status, 401);
  const inUrl = await fetch(`${BASE}/api/v1/command/snapshot${WEEK}&access_token=${token}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(inUrl.status, 400);
  assert.equal((await j(inUrl)).error.details.field, 'access_token');

  // An OAuth token (zpa_…) with every scope it can have never opens this door.
  const d = await sqlite();
  const owner = d.prepare(`SELECT id, workspace_id FROM users WHERE role='owner' LIMIT 1`).get() as any;
  const cid = `zpc_${randomBytes(18).toString('base64url')}`, gid = randomUUID(), oauth = `zpa_${randomBytes(32).toString('base64url')}`;
  d.prepare('INSERT INTO oauth_clients(id,workspace_id,name,redirect_uris,created_by,created_at) VALUES(?,?,?,?,?,?)').run(cid, owner.workspace_id, 'x', '["https://x.example/cb"]', 'o@x.co', Date.now());
  d.prepare('INSERT INTO oauth_grants(id,client_id,workspace_id,user_id,scopes,created_at) VALUES(?,?,?,?,?,?)').run(gid, cid, owner.workspace_id, owner.id, 'orders.read analytics.read leads.read', Date.now());
  d.prepare('INSERT INTO oauth_tokens(token_hash,kind,grant_id,scopes,expires_at,created_at) VALUES(?,?,?,?,?,?)').run(sha(oauth), 'access', gid, 'orders.read analytics.read leads.read', Date.now() + 3600_000, Date.now());
  d.close();
  const asOauth = await snap(WEEK, oauth);
  assert.equal(asOauth.status, 403);
  const e = await j(asOauth);
  assert.equal(e.error.code, 'SCOPE_MISSING'); assert.deepEqual(e.error.details, { required: 'command.read' });
  assert.equal((await fetch(`${BASE}/api/v1/orders`, { headers: { authorization: `Bearer ${oauth}` } })).status, 200, 'OAuth keeps working as before');

  // …and the system token opens nothing else.
  for (const path of ['/orders', '/analytics/daily', '/leads/count']) {
    const r = await fetch(`${BASE}/api/v1${path}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(r.status, 403, path);
    assert.equal((await j(r)).error.code, 'SCOPE_MISSING');
  }
});

test('read-only: nothing but GET is served, and the door writes no data', async () => {
  const d = await sqlite();
  const count = () => ['orders', 'leads', 'stats_daily', 'pages', 'held_orders'].map((t) => (d.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as any).n);
  const before = count();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = await fetch(`${BASE}/api/v1/command/snapshot${WEEK}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'DELETE' ? undefined : '{}' });
    assert.equal(r.status, 404, method);
    assert.equal((await j(r)).error.code, 'NOT_FOUND');
  }
  await snap(WEEK, token);
  assert.deepEqual(count(), before);
  d.close();
});

test('validation: from and to are required real days, in order, at most 366 days — 400 in the envelope naming the field', async () => {
  const cases: [string, string][] = [
    ['', 'from'], [`?from=${day(-6)}`, 'to'], [`?to=${TODAY}`, 'from'],
    [`?from=2026-13-01&to=${TODAY}`, 'from'], [`?from=2026-02-30&to=${TODAY}`, 'from'], [`?from=${day(-6)}&to=yesterday`, 'to'], [`?from=${day(-6)}T00:00:00Z&to=${TODAY}`, 'from'],
    [`?from=${TODAY}&to=${day(-1)}`, 'from'], [`?from=${day(-366)}&to=${TODAY}`, 'from'],
  ];
  for (const [qs, field] of cases) {
    const r = await snap(qs, token);
    assert.equal(r.status, 400, qs);
    const b = await j(r);
    assert.equal(b.error.code, 'VALIDATION_FAILED', qs); assert.equal(b.error.details.field, field, qs); assert.ok(b.request_id);
  }
  assert.equal((await snap(`?from=${day(-365)}&to=${TODAY}`, token)).status, 200, '366 days exactly is allowed');
  assert.equal((await snap(`?from=${TODAY}&to=${TODAY}`, token)).status, 200, 'a single day is allowed');
});

test('revoke and expiry: the next call is refused; the token is stored only as a hash and the audit holds no token', async () => {
  const d = await sqlite();
  const row = d.prepare('SELECT token_hash, last4 FROM system_tokens WHERE id=?').get(tokenId) as any;
  assert.equal(row.token_hash, sha(token));
  assert.ok(/^[0-9a-f]{64}$/.test(row.token_hash));
  const cols = (d.prepare('PRAGMA table_info(system_tokens)').all() as any[]).map((c) => c.name);
  assert.ok(!cols.includes('token'), 'no column holds a plain token');

  // A second token, cancelled from the screen: the very next call is a 401.
  const second = await j(await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'تجربة', days: 30 }) }));
  assert.equal((await snap(WEEK, second.token)).status, 200);
  const rv = await admin(`/system-tokens/${second.id}/revoke`, { method: 'POST' });
  assert.equal(rv.status, 200);
  assert.equal((await j(rv)).tokens.find((t: any) => t.id === second.id).status, 'revoked');
  assert.equal((await snap(WEEK, second.token)).status, 401);
  assert.equal((await admin('/system-tokens/nope/revoke', { method: 'POST' })).status, 404);

  // A third one runs out.
  const third = await j(await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'ينتهي' }) }));
  assert.equal((await snap(WEEK, third.token)).status, 200);
  d.prepare('UPDATE system_tokens SET expires_at=? WHERE id=?').run(Date.now() - 1000, third.id);
  assert.equal((await snap(WEEK, third.token)).status, 401);
  assert.equal((await j(await admin('/system-tokens')) as any).tokens.find((t: any) => t.id === third.id).status, 'expired');

  // The owner who minted a token stops being an owner: the token stops with them.
  const fourth = await j(await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'مالك' }) }));
  assert.equal((await snap(WEEK, fourth.token)).status, 200);
  d.prepare(`UPDATE system_tokens SET created_by='someone-else' WHERE id=?`).run(fourth.id);
  assert.equal((await snap(WEEK, fourth.token)).status, 401);

  const audits = d.prepare(`SELECT action, detail FROM audit_log WHERE action LIKE 'system_token.%'`).all() as { action: string; detail: string }[];
  const actions = new Set(audits.map((a) => a.action));
  assert.ok(actions.has('system_token.create') && actions.has('system_token.revoke'));
  assert.ok(!audits.some((a) => /zpk_/.test(a.detail ?? '')));
  d.close();
});

test('rate limit: 30 snapshots a minute per token, then 429 with Retry-After; another token is unaffected', async () => {
  const a = (await j(await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'حد أ' }) }))).token;
  const b = (await j(await admin('/system-tokens', { method: 'POST', body: JSON.stringify({ name: 'حد ب' }) }))).token;
  const one = `?from=${TODAY}&to=${TODAY}`;
  let ok = 0, limited: Response | null = null;
  for (let i = 0; i < 31; i++) { const r = await snap(one, a); if (r.status === 200) ok++; else { limited = r; break; } }
  assert.equal(ok, 30);
  assert.ok(limited && limited.status === 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  const e = await j(limited);
  assert.equal(e.error.code, 'RATE_LIMITED'); assert.ok(e.error.details.retry_after >= 1);
  assert.equal((await snap(one, b)).status, 200);
});
