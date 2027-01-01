// /api/v1: read-only numbers for other Zaki systems (contracts/zakipages-api.v1.json).
// Workspace-bound bearer tokens from oauth.ts; one scope per endpoint; the OMS's error envelope
// `{ error: { code, message, details }, request_id }`. NEVER a customer: no name, phone, address, notes, IP or browser.
// Two token families: OAuth access tokens (zpa_…, oauth.ts) for the three scopes above, and the owner-minted system tokens
// (zpk_…, system-tokens.ts) for `command.read` (the door of «مركز القيادة», GET /command/snapshot, command-snapshot.ts) and
// `catalog.read` (GET /catalog, catalog.ts: the products, prices and offers that sell now, for «رَدّ»'s call agent).
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { randomUUID } from 'node:crypto';
import { all, get, rateLimit, type Row } from './db.ts';
import { CONTRACT_KEYS, LEGACY_KEYS } from '../shared/attribution.ts';
import { onPrimaryHost, verifyAccess, type Scope } from './oauth.ts';
import { isSystemToken, verifySystemToken, type SystemScope } from './system-tokens.ts';
import { MAX_SNAPSHOT_DAYS, SNAPSHOT_PER_MINUTE, snapshot } from './command-snapshot.ts';
import { CATALOG_PER_MINUTE, catalog } from './catalog.ts';

/** Who is calling, whichever token family it came from: `key` names the connection for rate limits. */
type Caller = { key: string; workspaceId: string; scopes: string[] };
type Env = { Variables: { rid: string; auth: Caller } };
export const apiV1 = new Hono<Env>();

export const V1_CODE = {
  TOKEN_MISSING: 'TOKEN_MISSING', TOKEN_INVALID: 'TOKEN_INVALID', SCOPE_MISSING: 'SCOPE_MISSING', RATE_LIMITED: 'RATE_LIMITED',
  VALIDATION_FAILED: 'VALIDATION_FAILED', NOT_FOUND: 'NOT_FOUND', INTERNAL: 'INTERNAL',
} as const;
export const RATE_PER_MINUTE = 300;
export const MAX_LIMIT = 500;

function fail(c: Context<Env>, status: number, code: keyof typeof V1_CODE, message: string, details: Record<string, unknown> | null = null) {
  c.header('Cache-Control', 'no-store');
  return c.json({ error: { code, message, details }, request_id: c.get('rid') }, status as 400);
}

/** The caller's correlation id, bounded and stripped (it is echoed in a header), or a new one. */
const requestIdOf = (c: Context) => (c.req.header('x-request-id') ?? '').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 80) || `zp_${randomUUID()}`;

function callerOf(token: string): Caller | null {
  if (isSystemToken(token)) { const s = verifySystemToken(token); return s && { key: `sys:${s.tokenId}`, workspaceId: s.workspaceId, scopes: s.scopes }; }
  const o = verifyAccess(token);
  return o && { key: o.grantId, workspaceId: o.workspaceId, scopes: o.scopes };
}

apiV1.use('*', async (c, next) => {
  if (!onPrimaryHost(c)) return c.notFound();
  c.set('rid', requestIdOf(c));
  c.header('X-Request-Id', c.get('rid'));
  c.header('Cache-Control', 'no-store');
  // Tokens travel in the Authorization header only: a URL ends up in logs and in Referer.
  const q = new URL(c.req.url).searchParams;
  if (q.has('access_token')) return fail(c, 400, 'VALIDATION_FAILED', 'send the token in the Authorization header, never in the URL', { field: 'access_token' });
  const h = c.req.header('authorization') ?? '';
  const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(h);
  if (!m) { c.header('WWW-Authenticate', 'Bearer realm="zaki-pages"'); return fail(c, 401, 'TOKEN_MISSING', 'Authorization: Bearer <access token> is required'); }
  const auth = callerOf(m[1]);
  if (!auth) { c.header('WWW-Authenticate', 'Bearer realm="zaki-pages", error="invalid_token"'); return fail(c, 401, 'TOKEN_INVALID', 'the access token is unknown, expired or revoked'); }
  const rl = rateLimit(`api_v1:${auth.key}`, RATE_PER_MINUTE, 60_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return fail(c, 429, 'RATE_LIMITED', `at most ${RATE_PER_MINUTE} calls a minute per connection`, { retry_after: rl.retryAfter }); }
  c.set('auth', auth);
  await next();
});

const need = (scope: Scope | SystemScope): MiddlewareHandler<Env> => async (c, next) => {
  if (!c.get('auth').scopes.includes(scope)) {
    c.header('WWW-Authenticate', `Bearer realm="zaki-pages", error="insufficient_scope", scope="${scope}"`);
    return fail(c, 403, 'SCOPE_MISSING', `this endpoint needs the ${scope} scope`, { required: scope });
  }
  await next();
};

apiV1.onError((err, c) => {
  console.error('[api-v1]', c.get('rid'), err instanceof Error ? err.message : 'error');
  return fail(c, 500, 'INTERNAL', 'internal error');
});

// ── parameters ──────────────────────────────────────────────────────────
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
class Bad extends Error { field: string; constructor(field: string, message: string) { super(message); this.field = field; } }

function sinceOf(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 0;
  const t = ISO.test(raw) ? Date.parse(raw) : NaN;
  if (!Number.isFinite(t)) throw new Bad('since', 'since must be an ISO 8601 date or date-time, e.g. 2026-11-01T00:00:00Z');
  return t;
}
function limitOf(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 100;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) throw new Bad('limit', `limit must be an integer from 1 to ${MAX_LIMIT}`);
  return n;
}
const encodeCursor = (t: number, id: string) => Buffer.from(`${t}.${id}`).toString('base64url');
function decodeCursor(raw: string | undefined): { t: number; id: string } | null {
  if (!raw) return null;
  const s = /^[A-Za-z0-9_-]{1,200}$/.test(raw) ? Buffer.from(raw, 'base64url').toString('utf8') : '';
  const m = /^(\d{1,15})\.([A-Za-z0-9:-]{1,80})$/.exec(s);
  if (!m) throw new Bad('cursor', 'cursor is not one this API returned');
  return { t: Number(m[1]), id: m[2] };
}
function guard(c: Context<Env>, fn: () => Response): Response {
  try { return fn(); } catch (e) { if (e instanceof Bad) return fail(c, 400, 'VALIDATION_FAILED', e.message, { field: e.field }); throw e; }
}
const pageInWorkspace = (pageId: string, ws: string) => /^[\w-]{1,64}$/.test(pageId) && !!get('SELECT 1 x FROM pages WHERE id=? AND workspace_id=?', pageId, ws);

// ── GET /api/v1/orders ──────────────────────────────────────────────────
/** Every key an order may carry. Anything else never leaves (asserted by the tests). */
export const ORDER_KEYS = ['id', 'kind', 'order_number', 'page', 'created_at', 'status', 'pages_status', 'oms_state', 'hold_reason', 'value', 'currency', 'variant', 'attribution', 'event_id'] as const;
const ATTR_KEYS = new Set<string>([...CONTRACT_KEYS, ...LEGACY_KEYS]);

/** The attribution object as it went to the OMS, limited to the keys the OMS reads. */
function attributionOf(raw: string | null): Record<string, string> {
  let a: unknown = {};
  try { a = JSON.parse(raw ?? '{}'); } catch { /* none */ }
  const out: Record<string, string> = {};
  if (a && typeof a === 'object' && !Array.isArray(a)) for (const [k, v] of Object.entries(a)) if (ATTR_KEYS.has(k) && typeof v === 'string') out[k] = v;
  return out;
}

/** One word for what Pages knows: its own delivery to the OMS, then the OMS's state once it holds the order. */
function statusOf(o: Row): string {
  if (o.kind === 'held') return 'held';
  if (o.pstatus === 'sent') return o.oms_state && o.oms_state !== 'new' ? o.oms_state : 'placed';
  return ({ sending: 'sending', queued: 'queued', dead: 'failed', rejected: 'rejected' } as Record<string, string>)[o.pstatus] ?? o.pstatus;
}

apiV1.get('/orders', need('orders.read'), (c) => guard(c, () => {
  const ws = c.get('auth').workspaceId;
  const since = sinceOf(c.req.query('since'));
  const limit = limitOf(c.req.query('limit'));
  const cur = decodeCursor(c.req.query('cursor'));
  // Explicit columns: payload, match, receipt, visitor and country are never read here.
  const rows = all(`SELECT x.*, p.slug page_slug, p.name page_name FROM (
      SELECT o.id, 'order' kind, o.order_number, o.page_id, o.created_at, o.status pstatus, o.oms_state, NULL hold_reason, o.total, o.currency, o.variant, o.attribution, o.event_id
        FROM orders o WHERE o.workspace_id=?
      UNION ALL
      SELECT h.id, 'held', NULL, h.page_id, h.created_at, 'held', NULL, h.kind, NULL, NULL, h.variant, h.attribution, NULL
        FROM held_orders h WHERE h.workspace_id=?
    ) x LEFT JOIN pages p ON p.id=x.page_id
    WHERE x.created_at>=? AND (x.created_at>? OR (x.created_at=? AND x.id>?))
    ORDER BY x.created_at, x.id LIMIT ?`, ws, ws, since, cur?.t ?? -1, cur?.t ?? -1, cur?.id ?? '', limit + 1);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const data = page.map((o) => ({
    id: o.id as string,
    kind: o.kind as 'order' | 'held',
    order_number: (o.order_number as string | null) ?? null,
    page: { id: o.page_id as string, slug: (o.page_slug as string | null) ?? null, name: (o.page_name as string | null) ?? null },
    created_at: new Date(o.created_at).toISOString(),
    status: statusOf(o),
    pages_status: o.pstatus as string,
    oms_state: o.kind === 'held' ? null : (o.oms_state as string),
    hold_reason: (o.hold_reason as string | null) ?? null,
    value: typeof o.total === 'number' ? o.total : null,
    currency: (o.currency as string | null) ?? null,
    variant: o.variant as string,
    attribution: attributionOf(o.attribution),
    event_id: (o.event_id as string | null) ?? (o.order_number ? `${o.order_number}:Purchase` : null),
  }));
  const last = page.at(-1);
  return c.json({ data, has_more: more, next_cursor: more && last ? encodeCursor(last.created_at, last.id) : null, request_id: c.get('rid') });
}));

// ── GET /api/v1/analytics/daily ─────────────────────────────────────────
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

apiV1.get('/analytics/daily', need('analytics.read'), (c) => guard(c, () => {
  const ws = c.get('auth').workspaceId;
  const qTo = c.req.query('to'), qFrom = c.req.query('from'), pageId = c.req.query('page_id') ?? '';
  for (const [k, v] of [['from', qFrom], ['to', qTo]] as const) if (v && (!DAY.test(v) || !Number.isFinite(Date.parse(`${v}T00:00:00Z`)))) throw new Bad(k, `${k} must be a day, YYYY-MM-DD (UTC)`);
  const to = qTo || dayOf(Date.now());
  const from = qFrom || dayOf(Date.parse(`${to}T00:00:00Z`) - 29 * 864e5);
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5;
  if (span < 0) throw new Bad('from', 'from must not be after to');
  if (span > 365) throw new Bad('from', 'at most 366 days per call');
  if (pageId && !pageInWorkspace(pageId, ws)) return fail(c, 404, 'NOT_FOUND', 'no such page in this workspace', { field: 'page_id' });
  const rows = all(`SELECT s.day, s.page_id, p.slug, p.name, SUM(s.views) views, SUM(s.visitors) visitors, SUM(s.views_server) views_server, SUM(s.ics) ics,
      SUM(s.orders) orders, SUM(s.revenue) revenue, SUM(s.confirmed) confirmed, SUM(s.delivered) delivered, SUM(s.cancelled) cancelled, SUM(s.returned) returned
    FROM stats_daily s JOIN pages p ON p.id=s.page_id
    WHERE p.workspace_id=? AND s.day>=? AND s.day<=? ${pageId ? 'AND s.page_id=?' : ''}
    GROUP BY s.day, s.page_id ORDER BY s.day, s.page_id`, ws, from, to, ...(pageId ? [pageId] : []));
  const currency = (get(`SELECT currency FROM orders WHERE workspace_id=? AND currency IS NOT NULL ORDER BY created_at DESC LIMIT 1`, ws)?.currency as string | undefined) ?? null;
  const rate = (orders: number, visitors: number) => (visitors > 0 ? Math.round((orders / visitors) * 10000) / 10000 : null);
  const data = rows.map((r) => ({
    day: r.day as string, page: { id: r.page_id as string, slug: r.slug as string, name: r.name as string },
    views: Number(r.views), unique_visitors: Number(r.visitors), views_server: Number(r.views_server), form_starts: Number(r.ics),
    orders: Number(r.orders), revenue: round2(Number(r.revenue)), confirmed: Number(r.confirmed), delivered: Number(r.delivered),
    cancelled: Number(r.cancelled), returned: Number(r.returned), conversion_rate: rate(Number(r.orders), Number(r.visitors)),
  }));
  const sum = (k: keyof (typeof data)[number]) => data.reduce((n, d) => n + (d[k] as number), 0);
  const totals = {
    views: sum('views'), unique_visitors: sum('unique_visitors'), views_server: sum('views_server'), form_starts: sum('form_starts'), orders: sum('orders'),
    revenue: round2(sum('revenue')), confirmed: sum('confirmed'), delivered: sum('delivered'), cancelled: sum('cancelled'), returned: sum('returned'),
    conversion_rate: rate(sum('orders'), sum('unique_visitors')),
  };
  return c.json({ from, to, currency, data, totals, request_id: c.get('rid') });
}));

// ── GET /api/v1/leads/count ─────────────────────────────────────────────
apiV1.get('/leads/count', need('leads.read'), (c) => guard(c, () => {
  const ws = c.get('auth').workspaceId;
  const since = sinceOf(c.req.query('since'));
  const pageId = c.req.query('page_id') ?? '';
  if (pageId && !pageInWorkspace(pageId, ws)) return fail(c, 404, 'NOT_FOUND', 'no such page in this workspace', { field: 'page_id' });
  // Counts only: no row of the leads table ever leaves.
  const r = get(`SELECT COUNT(*) total, COALESCE(SUM(status='new'),0) s_new, COALESCE(SUM(status='contacted'),0) s_contacted, COALESCE(SUM(status='closed'),0) s_closed,
      COALESCE(SUM(oms_synced_at IS NOT NULL),0) synced, COALESCE(SUM(recovered_at IS NOT NULL),0) recovered,
      COALESCE(SUM(status='new' AND recovered_at IS NULL AND (oms_synced_at IS NULL OR oms_synced_at<updated_at)),0) pending,
      COALESCE(SUM(oms_error IS NOT NULL AND (oms_synced_at IS NULL OR oms_synced_at<updated_at)),0) failing
    FROM leads WHERE workspace_id=? AND created_at>=? ${pageId ? 'AND page_id=?' : ''}`, ws, since, ...(pageId ? [pageId] : []))!;
  return c.json({
    since: since ? new Date(since).toISOString() : null,
    total: Number(r.total),
    by_status: { new: Number(r.s_new), contacted: Number(r.s_contacted), closed: Number(r.s_closed) },
    synced_to_oms: Number(r.synced), pending_sync: Number(r.pending), sync_failing: Number(r.failing), recovered: Number(r.recovered),
    request_id: c.get('rid'),
  });
}));

// ── GET /api/v1/command/snapshot ────────────────────────────────────────
// «مركز القيادة»: per UTC day per page, visits / orders / abandoned carts / recovered. Aggregates only (contracts/command-snapshot.v1.json).
apiV1.get('/command/snapshot', need('command.read'), (c) => guard(c, () => {
  const rl = rateLimit(`command_snapshot:${c.get('auth').key}`, SNAPSHOT_PER_MINUTE, 60_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return fail(c, 429, 'RATE_LIMITED', `at most ${SNAPSHOT_PER_MINUTE} snapshots a minute per token`, { retry_after: rl.retryAfter }); }
  const qFrom = c.req.query('from'), qTo = c.req.query('to');
  for (const [k, v] of [['from', qFrom], ['to', qTo]] as const) {
    if (!v) throw new Bad(k, `${k} is required, a day: YYYY-MM-DD (UTC)`);
    const t = DAY.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN; // NaN for 2026-13-01; a round trip catches 2026-02-30 (rolled to 03-02)
    if (!Number.isFinite(t) || dayOf(t) !== v) throw new Bad(k, `${k} must be a real day, YYYY-MM-DD (UTC)`);
  }
  const span = (Date.parse(`${qTo}T00:00:00Z`) - Date.parse(`${qFrom}T00:00:00Z`)) / 864e5;
  if (span < 0) throw new Bad('from', 'from must not be after to');
  if (span + 1 > MAX_SNAPSHOT_DAYS) throw new Bad('from', `at most ${MAX_SNAPSHOT_DAYS} days per call`);
  return c.json(snapshot(c.get('auth').workspaceId, qFrom!, qTo!));
}));

// ── GET /api/v1/catalog ─────────────────────────────────────────────────
// What the stores sell now: products, prices, offers, stock, the owner's facts. No customer, no hidden offer (contracts/catalog.v1.json).
apiV1.get('/catalog', need('catalog.read'), async (c) => {
  const rl = rateLimit(`catalog:${c.get('auth').key}`, CATALOG_PER_MINUTE, 60_000);
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfter)); return fail(c, 429, 'RATE_LIMITED', `at most ${CATALOG_PER_MINUTE} catalog reads a minute per token`, { retry_after: rl.retryAfter }); }
  return c.json({ ...(await catalog(c.get('auth').workspaceId)), request_id: c.get('rid') });
});

// Registered last: anything else under /api/v1 is answered in the envelope, never by the public pages.
apiV1.all('*', (c) => fail(c, 404, 'NOT_FOUND', 'no such endpoint'));
