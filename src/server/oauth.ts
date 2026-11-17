// «اربط ← اسمح»: other Zaki systems read Pages through OAuth 2.1 (authorization code + PKCE S256, public clients).
// The owner registers an app, then approves it once on a consent screen; the app gets a short access token and a
// rotating refresh token. Tokens are opaque random strings and only their SHA-256 is stored; none is ever logged.
// Contract: contracts/zakipages-api.v1.json.
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { createHash, randomBytes } from 'node:crypto';
import { all, audit, db, get, rateLimit, run, tx, uid, type Row } from './db.ts';
import { config, primaryHost } from './config.ts';
import { hmac, safeEqual, sha256 } from './secrets.ts';
import { clientIp } from './public.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS oauth_clients_ws ON oauth_clients(workspace_id, created_at DESC);
CREATE TABLE IF NOT EXISTS oauth_grants (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, scopes TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER, revoked_reason TEXT);
CREATE INDEX IF NOT EXISTS oauth_grants_client ON oauth_grants(workspace_id, client_id);
CREATE TABLE IF NOT EXISTS oauth_codes (code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, scopes TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, grant_id TEXT);
CREATE TABLE IF NOT EXISTS oauth_tokens (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('access','refresh')), grant_id TEXT NOT NULL REFERENCES oauth_grants(id), scopes TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id);
CREATE INDEX IF NOT EXISTS oauth_tokens_exp ON oauth_tokens(expires_at);
`);

/** What each scope lets an app read, in the words the consent screen and the admin use. */
export const SCOPES = {
  'orders.read': 'الطلبات: رقم الطلب، الصفحة، الحالة، القيمة، ومن أي إعلان إجا',
  'analytics.read': 'التحليلات اليومية: الزيارات، بدء الطلب، الطلبات والتحويل لكل صفحة',
  'leads.read': 'عدد السلات المهجورة وحالاتها (أرقام بس)',
} as const;
export type Scope = keyof typeof SCOPES;
const SCOPE_NAMES = Object.keys(SCOPES) as Scope[];

export const CODE_TTL_MS = 90_000;
export const ACCESS_TTL_MS = 3600_000;
export const REFRESH_TTL_MS = 90 * 864e5;

const SESSION_COOKIE = 'zp_session'; // the admin session (admin.ts)
const csrfKey = hmac(config.appKey, 'oauth-consent-csrf');
const b64url = (buf: Buffer) => buf.toString('base64url');
const s256 = (verifier: string) => b64url(createHash('sha256').update(verifier).digest());
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CLIENT_ID = /^zpc_[A-Za-z0-9_-]{16,40}$/;
export const ACCESS_FORMAT = /^zpa_[A-Za-z0-9_-]{43}$/;
const REFRESH_FORMAT = /^zpr_[A-Za-z0-9_-]{43}$/;

export const issuer = () => config.publicBase;

/** OAuth and the API answer on the deployment's own address only, never on a customer's page domain. */
export function onPrimaryHost(c: Context): boolean {
  const host = (c.req.header('host') ?? '').toLowerCase();
  return host === primaryHost || host.startsWith('localhost') || host.startsWith('127.0.0.1');
}

export function parseScopes(raw: string): Scope[] | null {
  const parts = [...new Set(raw.split(' ').filter(Boolean))];
  if (!parts.length || parts.some((s) => !(SCOPE_NAMES as string[]).includes(s))) return null;
  return SCOPE_NAMES.filter((s) => parts.includes(s));
}

/** https only; plain http only to this machine (an app being built). Exact strings, no fragment, no user:pass. */
export function redirectUriProblem(raw: string): string | null {
  if (raw.length > 500) return 'رابط الرجوع طويل كتير';
  let u: URL;
  try { u = new URL(raw); } catch { return `رابط الرجوع مش صالح: ${raw.slice(0, 80)}`; }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return 'رابط الرجوع لازم يبدأ بـ https:// (إلا للتجربة على localhost)';
  if (u.hash || raw.includes('#')) return 'رابط الرجوع ما بيقبل # بآخره';
  if (u.username || u.password) return 'رابط الرجوع ما بيقبل اسم مستخدم أو كلمة سر';
  return null;
}

export const clientOf = (clientId: string): Row | undefined =>
  CLIENT_ID.test(clientId) ? get('SELECT * FROM oauth_clients WHERE id=? AND deleted_at IS NULL', clientId) : undefined;

const uriRegistered = (client: Row, uri: string) => (JSON.parse(client.redirect_uris) as string[]).reduce((hit, r) => safeEqual(r, uri) || hit, false);

export function newClientId(): string { return `zpc_${b64url(randomBytes(18))}`; }

// ── revoking ────────────────────────────────────────────────────────────
/** One authorization and every token it produced, at once. */
export function revokeGrant(grantId: string, reason: string, actor: string): boolean {
  const g = get('SELECT * FROM oauth_grants WHERE id=?', grantId);
  if (!g) return false;
  const now = Date.now();
  const changed = run('UPDATE oauth_grants SET revoked_at=?, revoked_reason=? WHERE id=? AND revoked_at IS NULL', now, reason, grantId).changes > 0;
  run('UPDATE oauth_tokens SET revoked_at=? WHERE grant_id=? AND revoked_at IS NULL', now, grantId);
  if (changed) audit(g.workspace_id, actor, 'oauth.revoke', g.client_id, { grant: grantId, reason });
  return changed;
}

/** «إلغاء الربط»: every authorization of this app in this workspace. */
export function revokeConnection(workspaceId: string, clientId: string, actor: string): number {
  let n = 0;
  for (const g of all('SELECT id FROM oauth_grants WHERE workspace_id=? AND client_id=? AND revoked_at IS NULL', workspaceId, clientId)) if (revokeGrant(g.id, 'admin', actor)) n++;
  return n;
}

// ── tokens ──────────────────────────────────────────────────────────────
function issueTokens(grantId: string, scopes: Scope[]) {
  const now = Date.now();
  const access = `zpa_${b64url(randomBytes(32))}`, refresh = `zpr_${b64url(randomBytes(32))}`;
  const ins = 'INSERT INTO oauth_tokens(token_hash,kind,grant_id,scopes,expires_at,created_at) VALUES(?,?,?,?,?,?)';
  run(ins, sha256(access), 'access', grantId, scopes.join(' '), now + ACCESS_TTL_MS, now);
  run(ins, sha256(refresh), 'refresh', grantId, scopes.join(' '), now + REFRESH_TTL_MS, now);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: scopes.join(' ') };
}

/** A grant still counts only while its app exists and the owner who approved it is still an owner of that workspace. */
const LIVE_GRANT = `JOIN oauth_clients cl ON cl.id=g.client_id AND cl.deleted_at IS NULL
  JOIN users u ON u.id=g.user_id AND u.workspace_id=g.workspace_id AND u.role='owner'`;

export type Bearer = { grantId: string; workspaceId: string; clientId: string; scopes: Scope[] };

/** The access token behind `Authorization: Bearer …`, or null. */
export function verifyAccess(token: string): Bearer | null {
  if (!ACCESS_FORMAT.test(token)) return null;
  const now = Date.now();
  const r = get(`SELECT t.scopes, g.id grant_id, g.workspace_id, g.client_id, g.last_used_at FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id ${LIVE_GRANT}
    WHERE t.token_hash=? AND t.kind='access' AND t.revoked_at IS NULL AND g.revoked_at IS NULL AND t.expires_at>?`, sha256(token), now);
  if (!r) return null;
  // «آخر استعمال» for the admin list, written at most once a minute.
  if (!r.last_used_at || now - r.last_used_at > 60_000) run('UPDATE oauth_grants SET last_used_at=? WHERE id=?', now, r.grant_id);
  return { grantId: r.grant_id, workspaceId: r.workspace_id, clientId: r.client_id, scopes: (r.scopes as string).split(' ') as Scope[] };
}

let lastSweep = 0;
function sweep() {
  const now = Date.now();
  if (now - lastSweep < 3600_000) return;
  lastSweep = now;
  run('DELETE FROM oauth_codes WHERE expires_at<?', now - 864e5);
  run('DELETE FROM oauth_tokens WHERE expires_at<?', now - 864e5);
}

// ── HTTP ────────────────────────────────────────────────────────────────
export const oauthApp = new Hono();

// Exact paths only: this app is mounted at the root, beside the public pages of every custom domain.
for (const p of ['/oauth/*', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource']) {
  oauthApp.use(p, async (c, next) => (onPrimaryHost(c) ? next() : c.notFound()));
}

oauthApp.get('/.well-known/oauth-authorization-server', (c) => {
  const base = issuer();
  c.header('Cache-Control', 'public, max-age=3600');
  return c.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: SCOPE_NAMES,
    authorization_response_iss_parameter_supported: true,
  });
});

oauthApp.get('/.well-known/oauth-protected-resource', (c) => {
  c.header('Cache-Control', 'public, max-age=3600');
  return c.json({ resource: `${issuer()}/api/v1`, authorization_servers: [issuer()], scopes_supported: SCOPE_NAMES, bearer_methods_supported: ['header'] });
});

// ── /oauth/authorize ────────────────────────────────────────────────────
type AuthReq = { client: Row; redirectUri: string; scopes: Scope[]; state: string; challenge: string };
type Checked = { ok: AuthReq } | { fatal: string } | { redirect: string };

function errorRedirect(redirectUri: string, error: string, description: string, state: string): string {
  const u = new URL(redirectUri);
  u.searchParams.set('error', error);
  u.searchParams.set('error_description', description);
  if (state) u.searchParams.set('state', state);
  u.searchParams.set('iss', issuer());
  return u.toString();
}

/** RFC 6749 §4.1.2.1: a bad app or return address is shown here; anything else goes back to the app as an error. */
function checkAuthorize(q: Record<string, string | undefined>, workspaceId: string): Checked {
  const client = clientOf(q.client_id ?? '');
  if (!client || client.workspace_id !== workspaceId) return { fatal: 'هالتطبيق مش مسجّل بحسابك. سجّله أول من «التطبيقات المربوطة».' };
  const redirectUri = q.redirect_uri ?? '';
  if (!redirectUri || !uriRegistered(client, redirectUri)) return { fatal: 'رابط الرجوع مش من الروابط المسجّلة لهالتطبيق.' };
  const state = q.state ?? '';
  if (state.length > 500) return { redirect: errorRedirect(redirectUri, 'invalid_request', 'state too long', '') };
  if (q.response_type !== 'code') return { redirect: errorRedirect(redirectUri, 'unsupported_response_type', 'response_type must be code', state) };
  if (q.code_challenge_method !== 'S256') return { redirect: errorRedirect(redirectUri, 'invalid_request', 'code_challenge_method must be S256', state) };
  if (!CHALLENGE.test(q.code_challenge ?? '')) return { redirect: errorRedirect(redirectUri, 'invalid_request', 'code_challenge must be the base64url SHA-256 of the verifier (43 chars)', state) };
  const scopes = parseScopes(q.scope ?? '');
  if (!scopes) return { redirect: errorRedirect(redirectUri, 'invalid_scope', `scope must be one or more of: ${SCOPE_NAMES.join(' ')}`, state) };
  return { ok: { client, redirectUri, scopes, state, challenge: q.code_challenge! } };
}

function sessionUser(c: Context): { user: Row; sessionHash: string } | null {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const sessionHash = sha256(token);
  const user = get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?', sessionHash, Date.now());
  return user ? { user, sessionHash } : null;
}

const paramsDigest = (r: AuthReq) => sha256([r.client.id, r.redirectUri, r.scopes.join(' '), r.state, r.challenge].join('\n'));
function csrfFor(sessionHash: string, r: AuthReq): string {
  const exp = Date.now() + 10 * 60_000;
  return `${exp}.${hmac(csrfKey, `${sessionHash}:${exp}:${paramsDigest(r)}`)}`;
}
function csrfOk(token: string, sessionHash: string, r: AuthReq): boolean {
  const [exp, sig] = token.split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  return safeEqual(sig, hmac(csrfKey, `${sessionHash}:${exp}:${paramsDigest(r)}`));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

function page(c: Context, status: number, body: string, formTarget = ''): Response {
  const nonce = b64url(randomBytes(16));
  c.header('Cache-Control', 'no-store');
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  // The approval form posts here and is answered with a redirect to the app, so the app's origin is a form target too.
  c.header('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'none'; form-action 'self'${formTarget ? ` ${formTarget}` : ''}; frame-ancestors 'none'; base-uri 'none'`);
  return c.html(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>اربط ← اسمح</title>
<style nonce="${nonce}">body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f5f7;font:16px/1.7 system-ui,"Segoe UI",Tahoma,sans-serif;color:#1f2430}
main{background:#fff;border:1px solid #e3e6eb;border-radius:16px;max-width:440px;width:calc(100% - 32px);padding:28px;box-shadow:0 6px 24px rgba(0,0,0,.06)}
.steps{color:#6b7280;font-size:14px;margin:0 0 8px}.steps b{color:#0f766e}h1{font-size:20px;margin:0 0 12px}ul{padding-inline-start:20px;margin:0 0 14px}li{margin:6px 0}
.never{background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:8px 12px;font-size:14px}.meta{color:#6b7280;font-size:13px}
.row{display:flex;gap:10px;margin-top:18px}button{flex:1;font:inherit;font-weight:700;padding:10px;border-radius:10px;border:1px solid #d1d5db;background:#fff;cursor:pointer}
button.allow{background:#0f766e;border-color:#0f766e;color:#fff}.err{color:#b91c1c}</style></head><body><main>${body}</main></body></html>`, status as 200);
}

const fatalPage = (c: Context, message: string) => page(c, 400, `<p class="steps">اربط ← <b>اسمح</b></p><h1>ما فينا نكمّل</h1><p class="err">${esc(message)}</p>`);

oauthApp.get('/oauth/authorize', (c) => {
  const s = sessionUser(c);
  if (!s) {
    const url = new URL(c.req.url);
    return c.redirect(`/admin/?next=${encodeURIComponent(`/oauth/authorize${url.search}`)}`, 302);
  }
  if (s.user.role !== 'owner') return fatalPage(c, 'بس صاحب الحساب بيقدر يربط تطبيقات. اطلب منه يفتح هالرابط.');
  const checked = checkAuthorize(c.req.query(), s.user.workspace_id);
  if ('fatal' in checked) return fatalPage(c, checked.fatal);
  if ('redirect' in checked) return c.redirect(checked.redirect, 302);
  const r = checked.ok;
  const hidden = { client_id: r.client.id, redirect_uri: r.redirectUri, scope: r.scopes.join(' '), state: r.state, code_challenge: r.challenge, code_challenge_method: 'S256', response_type: 'code', csrf: csrfFor(s.sessionHash, r) };
  const inputs = Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
  return page(c, 200, `<p class="steps">اربط ← <b>اسمح</b></p>
<h1><bdi>${esc(r.client.name)}</bdi> بدو يقرا:</h1>
<ul>${r.scopes.map((sc) => `<li>${esc(SCOPES[sc])}</li>`).join('')}</ul>
<p class="never">ولا مرة: اسم الزبون، رقمه، أو عنوانه. قراءة بس، ما بيقدر يغيّر شي.</p>
<p class="meta">بعد ما تسمح بيرجع على <bdi dir="ltr">${esc(new URL(r.redirectUri).host)}</bdi>. الحساب: <bdi dir="ltr">${esc(s.user.email)}</bdi>. فيك تلغي الربط أي وقت من «التطبيقات المربوطة».</p>
<form method="post" action="/oauth/authorize">${inputs}<div class="row"><button class="allow" name="decision" value="allow">اسمح</button><button name="decision" value="deny">رفض</button></div></form>`, new URL(r.redirectUri).origin);
});

oauthApp.post('/oauth/authorize', async (c) => {
  const s = sessionUser(c);
  if (!s) return fatalPage(c, 'انتهت الجلسة. سجّل الدخول وارجع افتح رابط الربط من التطبيق.');
  const origin = c.req.header('origin');
  if (origin && origin !== 'null') { try { if (new URL(origin).host !== c.req.header('host')) return fatalPage(c, 'طلب من مصدر مش موثوق.'); } catch { return fatalPage(c, 'طلب من مصدر مش موثوق.'); } }
  if (s.user.role !== 'owner') return fatalPage(c, 'بس صاحب الحساب بيقدر يربط تطبيقات.');
  const body = await c.req.parseBody().catch(() => ({})) as Record<string, unknown>;
  const f: Record<string, string> = {};
  for (const [k, v] of Object.entries(body)) if (typeof v === 'string') f[k] = v;
  const checked = checkAuthorize(f, s.user.workspace_id);
  if ('fatal' in checked) return fatalPage(c, checked.fatal);
  if ('redirect' in checked) return c.redirect(checked.redirect, 302);
  const r = checked.ok;
  if (!csrfOk(f.csrf ?? '', s.sessionHash, r)) return page(c, 403, `<p class="steps">اربط ← <b>اسمح</b></p><h1>ما فينا نكمّل</h1><p class="err">انتهت صلاحية الصفحة. ارجع افتح رابط الربط من التطبيق.</p>`);
  if (f.decision !== 'allow') {
    audit(s.user.workspace_id, s.user.email, 'oauth.deny', r.client.id, { scopes: r.scopes });
    return c.redirect(errorRedirect(r.redirectUri, 'access_denied', 'the owner refused', r.state), 302);
  }
  const code = b64url(randomBytes(32));
  run('INSERT INTO oauth_codes(code_hash,client_id,workspace_id,user_id,redirect_uri,challenge,scopes,expires_at) VALUES(?,?,?,?,?,?,?,?)',
    sha256(code), r.client.id, s.user.workspace_id, s.user.id, r.redirectUri, r.challenge, r.scopes.join(' '), Date.now() + CODE_TTL_MS);
  audit(s.user.workspace_id, s.user.email, 'oauth.grant', r.client.id, { scopes: r.scopes });
  const u = new URL(r.redirectUri);
  u.searchParams.set('code', code);
  if (r.state) u.searchParams.set('state', r.state);
  u.searchParams.set('iss', issuer());
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.redirect(u.toString(), 302);
});

// ── /oauth/token and /oauth/revoke ──────────────────────────────────────
function oauthError(c: Context, status: number, error: string, description: string) {
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  if (status === 401) c.header('WWW-Authenticate', 'Basic realm="zaki-pages"'); // RFC 6749 §5.2 for invalid_client
  return c.json({ error, error_description: description }, status as 400);
}

async function formOf(c: Context): Promise<Record<string, string> | null> {
  if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) return null;
  if (Number(c.req.header('content-length') ?? 0) > 8192) return null;
  const text = await c.req.text().catch(() => null);
  if (text === null || text.length > 8192) return null;
  const p = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const k of new Set(p.keys())) { if (p.getAll(k).length > 1) return null; out[k] = p.get(k)!; } // RFC 6749 §3.2: no repeated parameter
  return out;
}

oauthApp.post('/oauth/token', async (c) => {
  const rl = rateLimit(`oauth_token:${clientIp(c)}`, 60, 60_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return oauthError(c, 429, 'slow_down', 'too many token requests'); }
  const f = await formOf(c);
  if (!f) return oauthError(c, 400, 'invalid_request', 'send application/x-www-form-urlencoded, each parameter once');
  const client = clientOf(f.client_id ?? '');
  if (!client) return oauthError(c, 401, 'invalid_client', 'unknown client_id');
  const crl = rateLimit(`oauth_token_client:${client.id}`, 120, 60_000);
  if (!crl.ok) { c.header('Retry-After', String(crl.retryAfter)); return oauthError(c, 429, 'slow_down', 'too many token requests'); }
  sweep();
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');

  if (f.grant_type === 'authorization_code') {
    if (!f.code || !f.redirect_uri || !f.code_verifier) return oauthError(c, 400, 'invalid_request', 'code, redirect_uri and code_verifier are required');
    if (!VERIFIER.test(f.code_verifier)) return oauthError(c, 400, 'invalid_request', 'code_verifier must be 43-128 unreserved characters');
    const hash = sha256(f.code);
    const row = get('SELECT * FROM oauth_codes WHERE code_hash=?', hash);
    if (!row) return oauthError(c, 400, 'invalid_grant', 'unknown or expired code');
    // Single use, claimed atomically. A code seen twice means it leaked: whatever it already produced is revoked.
    if (run('UPDATE oauth_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL', Date.now(), hash).changes === 0) {
      if (row.grant_id) revokeGrant(row.grant_id, 'code_reuse', `app:${row.client_id}`);
      return oauthError(c, 400, 'invalid_grant', 'code already used');
    }
    // From here on the code is spent, whatever the outcome: a wrong verifier cannot be retried.
    if (row.expires_at < Date.now()) return oauthError(c, 400, 'invalid_grant', 'code expired');
    if (!safeEqual(row.client_id, client.id)) return oauthError(c, 400, 'invalid_grant', 'code was issued to another client');
    if (!safeEqual(row.redirect_uri, f.redirect_uri)) return oauthError(c, 400, 'invalid_grant', 'redirect_uri does not match the authorization request');
    if (!safeEqual(s256(f.code_verifier), row.challenge)) return oauthError(c, 400, 'invalid_grant', 'PKCE verification failed');
    if (client.workspace_id !== row.workspace_id || !get(`SELECT 1 x FROM users WHERE id=? AND workspace_id=? AND role='owner'`, row.user_id, row.workspace_id)) return oauthError(c, 400, 'invalid_grant', 'the approval is no longer valid');
    const scopes = (row.scopes as string).split(' ') as Scope[];
    const grantId = uid();
    const tokens = tx(() => {
      run('INSERT INTO oauth_grants(id,client_id,workspace_id,user_id,scopes,created_at) VALUES(?,?,?,?,?,?)', grantId, client.id, row.workspace_id, row.user_id, scopes.join(' '), Date.now());
      run('UPDATE oauth_codes SET grant_id=? WHERE code_hash=?', grantId, hash);
      return issueTokens(grantId, scopes);
    });
    return c.json(tokens);
  }

  if (f.grant_type === 'refresh_token') {
    if (!f.refresh_token) return oauthError(c, 400, 'invalid_request', 'refresh_token is required');
    if (!REFRESH_FORMAT.test(f.refresh_token)) return oauthError(c, 400, 'invalid_grant', 'unknown refresh token');
    const hash = sha256(f.refresh_token);
    const row = get(`SELECT t.*, g.client_id, g.workspace_id, g.revoked_at grant_revoked FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id WHERE t.token_hash=? AND t.kind='refresh'`, hash);
    if (!row || !safeEqual(row.client_id, client.id)) return oauthError(c, 400, 'invalid_grant', 'unknown refresh token');
    if (row.revoked_at || row.grant_revoked) return oauthError(c, 400, 'invalid_grant', 'refresh token revoked');
    if (row.expires_at < Date.now()) return oauthError(c, 400, 'invalid_grant', 'refresh token expired');
    // Checked before the token is spent, so a malformed request does not cost the app its connection.
    const had = (row.scopes as string).split(' ') as Scope[];
    let scopes = had;
    if (f.scope !== undefined && !row.used_at) {
      const asked = parseScopes(f.scope);
      if (!asked || asked.some((s) => !had.includes(s))) return oauthError(c, 400, 'invalid_scope', 'a refresh can only keep or narrow the granted scopes');
      scopes = asked;
    }
    // Rotation: each refresh token works once. A second use means two holders: the whole family is revoked.
    if (run('UPDATE oauth_tokens SET used_at=? WHERE token_hash=? AND used_at IS NULL', Date.now(), hash).changes === 0) {
      revokeGrant(row.grant_id, 'refresh_reuse', `app:${client.id}`);
      return oauthError(c, 400, 'invalid_grant', 'refresh token already used; every token of this authorization is now revoked');
    }
    if (!get(`SELECT 1 x FROM oauth_grants g ${LIVE_GRANT} WHERE g.id=?`, row.grant_id)) return oauthError(c, 400, 'invalid_grant', 'the approval is no longer valid');
    return c.json(issueTokens(row.grant_id, scopes));
  }

  return oauthError(c, 400, f.grant_type ? 'unsupported_grant_type' : 'invalid_request', 'grant_type must be authorization_code or refresh_token');
});

/** RFC 7009. Unknown tokens, and tokens of another app, are answered the same 200: nothing is revealed. */
oauthApp.post('/oauth/revoke', async (c) => {
  const rl = rateLimit(`oauth_revoke:${clientIp(c)}`, 60, 60_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return oauthError(c, 429, 'slow_down', 'too many requests'); }
  const f = await formOf(c);
  if (!f || !f.token) return oauthError(c, 400, 'invalid_request', 'token is required (application/x-www-form-urlencoded)');
  const client = clientOf(f.client_id ?? '');
  if (!client) return oauthError(c, 401, 'invalid_client', 'unknown client_id');
  if (ACCESS_FORMAT.test(f.token) || REFRESH_FORMAT.test(f.token)) {
    const row = get('SELECT t.kind, t.token_hash, t.grant_id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id WHERE t.token_hash=?', sha256(f.token));
    if (row && safeEqual(row.client_id, client.id)) {
      // A refresh token is the authorization itself: it goes with every token it produced (RFC 7009 §2.1).
      if (row.kind === 'refresh') revokeGrant(row.grant_id, 'client', `app:${client.id}`);
      else run('UPDATE oauth_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL', Date.now(), row.token_hash);
    }
  }
  c.header('Cache-Control', 'no-store');
  return c.body(null, 200);
});
