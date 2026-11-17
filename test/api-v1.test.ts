// /api/v1 and «اربط ← اسمح» (OAuth 2.1 + PKCE), end to end against a real server and the mock OMS.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4921, OMS = 4922;
const BASE = `http://localhost:${PORT}`, MOCK = `http://localhost:${OMS}`;
const WEBHOOK_SECRET = randomBytes(24).toString('hex');
const dir = mkdtempSync(join(tmpdir(), 'zp-api-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: MOCK, OMS_API_KEY: 'k'.repeat(32), OMS_API_SECRET: 's'.repeat(32), OMS_WEBHOOK_SECRET: WEBHOOK_SECRET, MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', ZP_LEAD_QUIET_MS: '600000', ZP_JOB_MS: '300', TRUST_PROXY: 'true',
  AI_API_KEY: '', META_GRAPH_BASE: 'http://localhost:1', TELEGRAM_API_BASE: 'http://localhost:1',
};
const procs: ChildProcess[] = [];
let cookie = '';
let ip = 0;
const ipHdr = () => ({ 'x-forwarded-for': `10.7.${Math.floor(++ip / 250)}.${ip % 250}` });
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}, ck = cookie) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie: ck, ...(init.headers ?? {}) } });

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

// ── fixtures: a page, orders with an ad, a held duplicate, a cart ──
const NAME = 'سمير الحلبي', ADDRESS = 'شارع الجامعة بناية 12', NOTES = 'اتصل قبل ما توصل';
const phones: string[] = [];
let pageId = '', slug = '';
const order = (phone: string, attr: object = { utm_source: 'facebook', utm_content: '120200000000001', utm_campaign: '120200000000003', fbclid: 'IwAR-test' }) => fetch(`${BASE}/lp-api/order/${slug}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() },
  body: JSON.stringify({ full_name: NAME, phone, alt_phone: '', address: ADDRESS, city: 'عمّان', notes: NOTES, offerId: 'of-h2', website: '', ms: 5000, variant: 'a', attr }),
});
const newPhone = () => { const p = `079${String(Math.floor(1e6 + Math.random() * 8e6))}`; phones.push(p); return p; };

// ── PKCE helpers ──
const REDIRECT = 'https://mb.example/oauth/cb';
let clientId = '';
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const authorizeUrl = (q: Record<string, string>) => `${BASE}/oauth/authorize?${new URLSearchParams(q)}`;
const baseQuery = (challenge: string, scope = 'orders.read analytics.read leads.read', state = 'st-1') => ({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope, state, code_challenge: challenge, code_challenge_method: 'S256' });

/** GET the consent screen, then POST «اسمح» with its hidden fields: the code that comes back. */
async function consent(q: Record<string, string>, decision = 'allow'): Promise<URL> {
  const page = await fetch(authorizeUrl(q), { headers: { cookie }, redirect: 'manual' });
  assert.equal(page.status, 200);
  const html = await page.text();
  const fields = Object.fromEntries([...html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"')]));
  const r = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: BASE }, body: new URLSearchParams({ ...fields, decision }), redirect: 'manual' });
  assert.equal(r.status, 302);
  return new URL(r.headers.get('location')!);
}
async function codeFor(scope?: string) { const p = pkce(); const loc = await consent(baseQuery(p.challenge, scope)); return { code: loc.searchParams.get('code')!, ...p }; }
const tokenReq = (body: Record<string, string>, ct = 'application/x-www-form-urlencoded') => fetch(`${BASE}/oauth/token`, { method: 'POST', headers: { 'content-type': ct, ...ipHdr() }, body: ct.includes('json') ? JSON.stringify(body) : new URLSearchParams(body) });
const exchange = (code: string, verifier: string, over: Record<string, string> = {}) => tokenReq({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, ...over });
async function tokensFor(scope?: string) { const c = await codeFor(scope); const r = await exchange(c.code, c.verifier); assert.equal(r.status, 200); return j(r); }
const api = (path: string, token: string, headers: Record<string, string> = {}) => fetch(`${BASE}/api/v1${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } });

test('fixtures: a published page, three orders with an ad, a held duplicate, an abandoned cart', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل API', slug: 'honey-api', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  pageId = c.id; slug = c.slug;
  assert.equal((await admin(`/pages/${pageId}/publish`, { method: 'POST' })).status, 200);
  await fetch(`${BASE}/lp-api/e`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ t: 'view', p: pageId, v: 'a', n: 1, u: 'facebook' }) });
  const dup = newPhone();
  for (const p of [newPhone(), newPhone(), dup]) assert.equal((await order(p)).status, 200);
  const held = await j(await order(dup));
  assert.equal(held.held, 'duplicate');
  const lead = await fetch(`${BASE}/lp-api/lead/${slug}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile', ...ipHdr() }, body: JSON.stringify({ key: randomUUID(), name: NAME, phone: newPhone(), city: 'عمّان' }) });
  assert.equal(lead.status, 204);
});

test('discovery metadata says S256 only, public clients, the three scopes', async () => {
  const m = await j(await fetch(`${BASE}/.well-known/oauth-authorization-server`));
  assert.equal(m.issuer, BASE);
  assert.equal(m.authorization_endpoint, `${BASE}/oauth/authorize`);
  assert.equal(m.token_endpoint, `${BASE}/oauth/token`);
  assert.equal(m.revocation_endpoint, `${BASE}/oauth/revoke`);
  assert.deepEqual(m.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(m.token_endpoint_auth_methods_supported, ['none']);
  assert.deepEqual(m.scopes_supported, ['orders.read', 'analytics.read', 'leads.read']);
  const pr = await j(await fetch(`${BASE}/.well-known/oauth-protected-resource`));
  assert.equal(pr.resource, `${BASE}/api/v1`);
});

test('admin: only https (or localhost) return addresses; an owner registers an app; others cannot', async () => {
  for (const bad of ['http://mb.example/cb', 'https://mb.example/cb#x', 'javascript:alert(1)', 'https://u:p@mb.example/cb']) {
    assert.equal((await admin('/apps', { method: 'POST', body: JSON.stringify({ name: 'x', redirectUris: [bad] }) })).status, 400, bad);
  }
  const r = await j(await admin('/apps', { method: 'POST', body: JSON.stringify({ name: 'الميديا باير', redirectUris: [REDIRECT, 'http://localhost:5555/cb'] }) }));
  clientId = r.id;
  assert.match(clientId, /^zpc_/);
  assert.equal(r.apps[0].connected, false);
  // Another member of the workspace (a publisher) sees none of it.
  assert.equal((await admin('/users', { method: 'POST', body: JSON.stringify({ email: 'v@x.co', password: 'password-1234', role: 'publisher', name: 'ناشر' }) })).status, 200);
  const other = (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr() }, body: JSON.stringify({ email: 'v@x.co', password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
  assert.equal((await admin('/apps', {}, other)).status, 403);
  assert.equal((await admin('/apps', { method: 'POST', body: JSON.stringify({ name: 'x', redirectUris: [REDIRECT] }) }, other)).status, 403);
  assert.equal((await admin(`/apps/${clientId}/revoke`, { method: 'POST' }, other)).status, 403);
  // …and cannot approve one either.
  const p = pkce();
  const page = await fetch(authorizeUrl(baseQuery(p.challenge)), { headers: { cookie: other }, redirect: 'manual' });
  assert.equal(page.status, 400);
  assert.ok(!(await page.text()).includes('name="csrf"'));
});

test('authorize: signed out goes to the admin login and back; bad app or return address never redirects', async () => {
  const p = pkce();
  const out = await fetch(authorizeUrl(baseQuery(p.challenge)), { redirect: 'manual' });
  assert.equal(out.status, 302);
  const loc = new URL(out.headers.get('location')!, BASE);
  assert.equal(loc.pathname, '/admin/');
  assert.match(loc.searchParams.get('next')!, /^\/oauth\/authorize\?/);

  const wrongUri = await fetch(authorizeUrl({ ...baseQuery(p.challenge), redirect_uri: 'https://evil.example/cb' }), { headers: { cookie }, redirect: 'manual' });
  assert.equal(wrongUri.status, 400);
  assert.equal(wrongUri.headers.get('location'), null);
  const wrongClient = await fetch(authorizeUrl({ ...baseQuery(p.challenge), client_id: 'zpc_doesnotexist000000000' }), { headers: { cookie }, redirect: 'manual' });
  assert.equal(wrongClient.status, 400);

  // Everything else goes back to the app as an OAuth error, with its state.
  const cases: [Record<string, string>, string][] = [
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: '' }, 'invalid_request'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ scope: 'orders.write' }, 'invalid_scope'],
  ];
  for (const [over, error] of cases) {
    const r = await fetch(authorizeUrl({ ...baseQuery(p.challenge), ...over }), { headers: { cookie }, redirect: 'manual' });
    assert.equal(r.status, 302, JSON.stringify(over));
    const u = new URL(r.headers.get('location')!);
    assert.equal(`${u.origin}${u.pathname}`, REDIRECT);
    assert.equal(u.searchParams.get('error'), error);
    assert.equal(u.searchParams.get('state'), 'st-1');
    assert.equal(u.searchParams.get('code'), null);
  }
});

test('consent screen: Arabic, framed by nobody, CSRF-bound; «رفض» returns access_denied', async () => {
  const p = pkce();
  const page = await fetch(authorizeUrl(baseQuery(p.challenge)), { headers: { cookie } });
  const html = await page.text();
  assert.match(html, /الميديا باير<\/bdi> بدو يقرا:/);
  assert.match(html, /اسمح/); assert.match(html, /رفض/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  const csp = page.headers.get('content-security-policy')!;
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self' https:\/\/mb\.example/);
  assert.ok(!/script-src/.test(csp));
  assert.equal(page.headers.get('cache-control'), 'no-store');

  const fields = Object.fromEntries([...html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));
  // A forged form (no or wrong token, or another tab's scopes) is refused.
  for (const over of [{ csrf: '' }, { csrf: `${Date.now() + 60_000}.${'0'.repeat(64)}` }, { scope: 'orders.read' }] as Record<string, string>[]) {
    const r = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...fields, ...over, decision: 'allow' }), redirect: 'manual' });
    assert.equal(r.status, 403, JSON.stringify(over));
  }
  const cross = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' }, body: new URLSearchParams({ ...fields, decision: 'allow' }), redirect: 'manual' });
  assert.equal(cross.status, 400);
  assert.equal(cross.headers.get('location'), null);

  const denied = await consent(baseQuery(p.challenge), 'deny');
  assert.equal(denied.searchParams.get('error'), 'access_denied');
  assert.equal(denied.searchParams.get('state'), 'st-1');
});

test('full flow: authorize → consent → code → token → each endpoint', async () => {
  const p = pkce();
  const loc = await consent(baseQuery(p.challenge));
  assert.equal(`${loc.origin}${loc.pathname}`, REDIRECT);
  assert.equal(loc.searchParams.get('state'), 'st-1');
  assert.equal(loc.searchParams.get('iss'), BASE);
  const code = loc.searchParams.get('code')!;
  assert.ok(code.length >= 43);
  const r = await exchange(code, p.verifier);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const t = await j(r);
  assert.equal(t.token_type, 'Bearer');
  assert.equal(t.expires_in, 3600);
  assert.equal(t.scope, 'orders.read analytics.read leads.read');
  assert.match(t.access_token, /^zpa_[A-Za-z0-9_-]{43}$/);
  assert.match(t.refresh_token, /^zpr_[A-Za-z0-9_-]{43}$/);

  const orders = await api('/orders', t.access_token, { 'x-request-id': 'mb_req-1' });
  assert.equal(orders.status, 200);
  assert.equal(orders.headers.get('x-request-id'), 'mb_req-1');
  assert.equal(orders.headers.get('cache-control'), 'no-store');
  const o = await j(orders);
  assert.equal(o.data.length, 4);
  assert.equal(o.has_more, false);
  const placed = o.data.filter((x: any) => x.kind === 'order');
  assert.equal(placed.length, 3);
  for (const x of placed) {
    assert.equal(x.status, 'placed');
    assert.equal(x.pages_status, 'sent');
    assert.match(x.order_number, /\S/);
    assert.equal(typeof x.value, 'number');
    assert.match(x.event_id, /^ev-/);
    assert.deepEqual(x.page, { id: pageId, slug, name: 'عسل API' });
    assert.equal(x.attribution.ad_id, '120200000000001');
    assert.equal(x.attribution.campaign_id, '120200000000003');
    assert.equal(x.attribution.method, 'url_tags');
    assert.equal(x.attribution.fbclid, 'IwAR-test');
  }
  const held = o.data.find((x: any) => x.kind === 'held');
  assert.equal(held.status, 'held');
  assert.equal(held.hold_reason, 'duplicate');
  assert.equal(held.order_number, null);
  assert.equal(held.attribution.ad_id, '120200000000001');

  const a = await j(await api('/analytics/daily', t.access_token));
  const today = new Date().toISOString().slice(0, 10);
  const row = a.data.find((d: any) => d.page.id === pageId && d.day === today);
  assert.ok(row, JSON.stringify(a));
  assert.equal(row.orders, 3);
  assert.ok(row.revenue > 0);
  assert.equal(a.to, today);
  assert.equal(a.totals.orders >= 3, true);
  for (const k of ['views', 'unique_visitors', 'form_starts', 'confirmed', 'conversion_rate']) assert.ok(k in row, k);

  const l = await j(await api('/leads/count', t.access_token));
  assert.equal(l.total, 1);
  assert.deepEqual(l.by_status, { new: 1, contacted: 0, closed: 0 });
  assert.equal(l.synced_to_oms, 0);
  assert.equal(l.pending_sync, 1);
  assert.deepEqual(Object.keys(l).sort(), ['by_status', 'pending_sync', 'recovered', 'request_id', 'since', 'synced_to_oms', 'sync_failing', 'total'].sort());

  // «آخر استعمال» shows up in the admin list.
  const apps = await j(await admin('/apps'));
  const app = apps.apps.find((x: any) => x.id === clientId);
  assert.equal(app.connected, true);
  assert.ok(app.lastUsedAt > 0);
  assert.deepEqual(app.scopes.sort(), ['analytics.read', 'leads.read', 'orders.read']);
});

test('orders never carry a customer: keys allow-list, and no name, phone, address or notes anywhere', async () => {
  const t = await tokensFor('orders.read');
  const body = await (await api('/orders?limit=500', t.access_token)).text();
  const o = JSON.parse(body);
  const allowed = ['id', 'kind', 'order_number', 'page', 'created_at', 'status', 'pages_status', 'oms_state', 'hold_reason', 'value', 'currency', 'variant', 'attribution', 'event_id'];
  for (const x of o.data) {
    assert.deepEqual(Object.keys(x).sort(), [...allowed].sort());
    assert.deepEqual(Object.keys(x.page).sort(), ['id', 'name', 'slug']);
    for (const v of Object.values(x.attribution)) assert.equal(typeof v, 'string');
  }
  for (const secret of [NAME, ADDRESS, NOTES, 'سمير', ...phones, ...phones.map((p) => p.slice(1)), ...phones.map((p) => `962${p.slice(1)}`)]) assert.ok(!body.includes(secret), `leaked ${secret}`);
  for (const key of ['full_name', 'phone', 'alt_phone', 'address', 'notes', '"ip"', 'user_agent', 'client_user_agent', '"ua"', 'match', 'payload', 'visitor', '"city"']) assert.ok(!body.includes(key), `key ${key}`);
});

test('orders: cursor pagination walks every order once; since filters; bad parameters answer in the envelope', async () => {
  const t = await tokensFor('orders.read');
  const all = (await j(await api('/orders', t.access_token))).data.map((x: any) => x.id);
  const seen: string[] = [];
  let cursor = '';
  for (let i = 0; i < 10; i++) {
    const r = await j(await api(`/orders?limit=1${cursor ? `&cursor=${cursor}` : ''}`, t.access_token));
    seen.push(...r.data.map((x: any) => x.id));
    if (!r.has_more) { assert.equal(r.next_cursor, null); break; }
    cursor = r.next_cursor;
  }
  assert.deepEqual(seen, all);
  const future = await j(await api(`/orders?since=${encodeURIComponent(new Date(Date.now() + 3600_000).toISOString())}`, t.access_token));
  assert.deepEqual(future.data, []);
  const past = await j(await api('/orders?since=2020-01-01', t.access_token));
  assert.equal(past.data.length, all.length);

  for (const q of ['since=yesterday', 'limit=0', 'limit=501', 'cursor=@@@', `cursor=${Buffer.from('x').toString('base64url')}`]) {
    const r = await api(`/orders?${q}`, t.access_token);
    assert.equal(r.status, 400, q);
    const e = await j(r);
    assert.equal(e.error.code, 'VALIDATION_FAILED');
    assert.match(e.request_id, /\S/);
    assert.ok(e.error.details.field);
  }
});

test('an OMS status reaches the API: a confirmed order reads confirmed', async () => {
  const t = await tokensFor('orders.read');
  const first = (await j(await api('/orders', t.access_token))).data.find((x: any) => x.kind === 'order');
  const body = JSON.stringify({ event: 'order.confirmed', data: { orderNumber: first.order_number } });
  const ts = String(Date.now());
  const r = await fetch(`${BASE}/webhooks/oms`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-zaki-timestamp': ts, 'x-zaki-delivery': randomUUID(), 'x-zaki-signature': `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(`${ts}.${body}`).digest('hex')}` }, body });
  assert.equal(r.status, 200);
  const again = (await j(await api('/orders', t.access_token))).data.find((x: any) => x.id === first.id);
  assert.equal(again.status, 'confirmed');
  assert.equal(again.oms_state, 'confirmed');
});

test('token endpoint: wrong verifier, wrong redirect, other client, reused code are all refused', async () => {
  const a = await codeFor();
  const bad = await exchange(a.code, pkce().verifier);
  assert.equal(bad.status, 400);
  assert.equal((await j(bad)).error, 'invalid_grant');
  // The code is spent by the failed attempt: the right verifier no longer helps.
  assert.equal((await j(await exchange(a.code, a.verifier))).error, 'invalid_grant');

  const b = await codeFor();
  assert.equal((await j(await exchange(b.code, b.verifier, { redirect_uri: 'http://localhost:5555/cb' }))).error, 'invalid_grant');

  const c = await codeFor();
  const unknown = await exchange(c.code, c.verifier, { client_id: 'zpc_doesnotexist000000000' });
  assert.equal(unknown.status, 401);
  assert.equal((await j(unknown)).error, 'invalid_client');

  // Reuse of a good code: refused, and the tokens it already gave are revoked.
  const d = await codeFor();
  const ok = await j(await exchange(d.code, d.verifier));
  assert.equal((await api('/orders', ok.access_token)).status, 200);
  const reuse = await exchange(d.code, d.verifier);
  assert.equal((await j(reuse)).error, 'invalid_grant');
  assert.equal((await api('/orders', ok.access_token)).status, 401);
  assert.equal((await j(await tokenReq({ grant_type: 'refresh_token', refresh_token: ok.refresh_token, client_id: clientId }))).error, 'invalid_grant');

  // Form-encoded only; known grant types only.
  assert.equal((await j(await tokenReq({ grant_type: 'authorization_code', code: 'x', client_id: clientId }, 'application/json'))).error, 'invalid_request');
  assert.equal((await j(await tokenReq({ grant_type: 'password', client_id: clientId }))).error, 'unsupported_grant_type');
  assert.equal((await j(await tokenReq({ grant_type: 'client_credentials', client_id: clientId }))).error, 'unsupported_grant_type');
});

test('refresh: rotates on every use; a reused refresh token revokes the whole family', async () => {
  const t1 = await tokensFor();
  const r2 = await tokenReq({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: clientId });
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('cache-control'), 'no-store');
  const t2 = await j(r2);
  assert.notEqual(t2.refresh_token, t1.refresh_token);
  assert.notEqual(t2.access_token, t1.access_token);
  assert.equal((await api('/orders', t2.access_token)).status, 200);
  // The old refresh token, seen again: everything from this approval stops.
  const reuse = await tokenReq({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: clientId });
  assert.equal(reuse.status, 400);
  assert.equal((await j(reuse)).error, 'invalid_grant');
  assert.equal((await api('/orders', t2.access_token)).status, 401);
  assert.equal((await api('/orders', t1.access_token)).status, 401);
  assert.equal((await j(await tokenReq({ grant_type: 'refresh_token', refresh_token: t2.refresh_token, client_id: clientId }))).error, 'invalid_grant');
});

test('refresh: can narrow scopes, never widen; another client cannot use it', async () => {
  const t = await tokensFor('orders.read analytics.read');
  const other = await j(await admin('/apps', { method: 'POST', body: JSON.stringify({ name: 'تطبيق تاني', redirectUris: ['https://other.example/cb'] }) }));
  assert.equal((await j(await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: other.id }))).error, 'invalid_grant');
  assert.equal((await j(await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId, scope: 'orders.read leads.read' }))).error, 'invalid_scope');
  const narrow = await j(await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId, scope: 'analytics.read' }));
  assert.equal(narrow.scope, 'analytics.read');
  assert.equal((await api('/orders', narrow.access_token)).status, 403);
  assert.equal((await api('/analytics/daily', narrow.access_token)).status, 200);
  await admin(`/apps/${other.id}`, { method: 'DELETE' });
});

test('scopes: each endpoint needs its own (403 SCOPE_MISSING)', async () => {
  const t = await tokensFor('analytics.read');
  assert.equal((await api('/analytics/daily', t.access_token)).status, 200);
  for (const [path, scope] of [['/orders', 'orders.read'], ['/leads/count', 'leads.read']]) {
    const r = await api(path, t.access_token);
    assert.equal(r.status, 403);
    const e = await j(r);
    assert.equal(e.error.code, 'SCOPE_MISSING');
    assert.equal(e.error.details.required, scope);
    assert.match(r.headers.get('www-authenticate')!, /insufficient_scope/);
  }
  const l = await tokensFor('leads.read');
  assert.equal((await api('/leads/count', l.access_token)).status, 200);
  assert.equal((await api('/orders', l.access_token)).status, 403);
});

test('bearer only: no token, a bad token, or a token in the URL are refused', async () => {
  const none = await fetch(`${BASE}/api/v1/orders`);
  assert.equal(none.status, 401);
  assert.equal((await j(none)).error.code, 'TOKEN_MISSING');
  assert.match(none.headers.get('www-authenticate')!, /^Bearer/);
  const bad = await api('/orders', `zpa_${randomBytes(32).toString('base64url')}`);
  assert.equal(bad.status, 401);
  assert.equal((await j(bad)).error.code, 'TOKEN_INVALID');
  const t = await tokensFor('orders.read');
  const inUrl = await fetch(`${BASE}/api/v1/orders?access_token=${t.access_token}`);
  assert.equal(inUrl.status, 400);
  // A refresh token is not an access token.
  assert.equal((await api('/orders', t.refresh_token)).status, 401);
  const missing = await api('/nothing-here', t.access_token);
  assert.equal(missing.status, 404);
  assert.equal((await j(missing)).error.code, 'NOT_FOUND');
});

test('analytics and leads: page filter is workspace-bound; date range validated', async () => {
  const t = await tokensFor('analytics.read leads.read');
  assert.equal((await api(`/analytics/daily?page_id=${pageId}`, t.access_token)).status, 200);
  assert.equal((await j(await api(`/analytics/daily?page_id=${randomUUID()}`, t.access_token))).error.code, 'NOT_FOUND');
  assert.equal((await api('/analytics/daily?from=2026-02-01&to=2026-01-01', t.access_token)).status, 400);
  assert.equal((await api('/analytics/daily?from=2020-01-01&to=2026-01-01', t.access_token)).status, 400);
  assert.equal((await api('/analytics/daily?from=01-01-2026', t.access_token)).status, 400);
  const f = await j(await api(`/leads/count?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`, t.access_token));
  assert.equal(f.total, 0);
});

test('RFC 7009 revoke: an access token alone, or a refresh token with its family', async () => {
  const t = await tokensFor('orders.read');
  const revoke = (token: string, client = clientId) => fetch(`${BASE}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...ipHdr() }, body: new URLSearchParams({ token, client_id: client }) });
  assert.equal((await revoke(`zpa_${randomBytes(32).toString('base64url')}`)).status, 200); // unknown: same answer
  assert.equal((await revoke(t.access_token)).status, 200);
  assert.equal((await api('/orders', t.access_token)).status, 401);
  const fresh = await j(await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId }));
  assert.equal((await api('/orders', fresh.access_token)).status, 200);
  assert.equal((await revoke(fresh.refresh_token)).status, 200);
  assert.equal((await api('/orders', fresh.access_token)).status, 401);
  assert.equal((await revoke(t.access_token, 'zpc_doesnotexist000000000')).status, 401);
});

test('admin «إلغاء الربط» kills every token of the app at once, and is in the audit log', async () => {
  const a = await tokensFor(), b = await tokensFor('leads.read');
  assert.equal((await api('/orders', a.access_token)).status, 200);
  const r = await j(await admin(`/apps/${clientId}/revoke`, { method: 'POST' }));
  assert.ok(r.revoked >= 2);
  assert.equal(r.apps.find((x: any) => x.id === clientId).connected, false);
  assert.equal((await api('/orders', a.access_token)).status, 401);
  assert.equal((await api('/leads/count', b.access_token)).status, 401);
  assert.equal((await j(await tokenReq({ grant_type: 'refresh_token', refresh_token: a.refresh_token, client_id: clientId }))).error, 'invalid_grant');
  // A new «اسمح» connects it again; deleting the app ends that too, and the old client_id stops working.
  const c = await tokensFor('orders.read');
  assert.equal((await api('/orders', c.access_token)).status, 200);
  assert.equal((await admin(`/apps/${clientId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await api('/orders', c.access_token)).status, 401);
  const gone = await tokenReq({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: clientId });
  assert.equal(gone.status, 401);
  assert.equal((await j(gone)).error, 'invalid_client');
});

test('tokens are stored only as hashes; every grant and revoke is audited, without a token', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'zaki-pages.db'), { readOnly: true });
  const rows = db.prepare('SELECT token_hash FROM oauth_tokens').all() as { token_hash: string }[];
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash)));
  const audits = db.prepare(`SELECT action, detail FROM audit_log WHERE action LIKE 'oauth.%'`).all() as { action: string; detail: string }[];
  const actions = new Set(audits.map((x) => x.action));
  for (const a of ['oauth.client.create', 'oauth.grant', 'oauth.deny', 'oauth.revoke', 'oauth.client.delete']) assert.ok(actions.has(a), a);
  assert.ok(audits.some((x) => x.action === 'oauth.revoke' && x.detail.includes('refresh_reuse')));
  assert.ok(!audits.some((x) => /zp[ar]_/.test(x.detail ?? '')));
  db.close();
  // The contract file exists and names the never-list.
  const contract = JSON.parse(readFileSync('contracts/zakipages-api.v1.json', 'utf8'));
  assert.equal(contract.version, 'v1');
  assert.ok(contract.never.length > 0);
});
