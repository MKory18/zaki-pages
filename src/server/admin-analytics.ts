// The analytics screen: one period against the one before it, the funnel, and who the visitors were.
import { adminApp, hereStore } from './admin.ts';
import { all, get, type Row } from './db.ts';

const METRICS = ['visitors', 'views', 'ics', 'orders', 'revenue', 'confirmed', 'delivered', 'cancelled', 'returned'] as const;
const sums = METRICS.map((m) => `COALESCE(SUM(s.${m}),0) ${m}`).join(', ');

adminApp.get('/analytics', (c) => {
  const ws = (c.get('user') as Row).workspace_id;
  const days = Math.min(90, Math.max(1, Math.round(Number(c.req.query('days') ?? 30)) || 30));
  const pageId = c.req.query('pageId') ?? '';
  // The country the person works in: its pages, its carts, its orders.
  const cc = hereStore(c);
  const scope = `AND p.store_id=?${pageId ? ' AND s.page_id=?' : ''}`;
  const a = pageId ? [ws, cc, pageId] : [ws, cc];
  const since = `date('now','-${days - 1} day')`;
  const prevFrom = `date('now','-${days * 2 - 1} day')`;
  const from = `FROM stats_daily s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? ${scope}`;

  const series = all(`SELECT s.day, ${sums} ${from} AND s.day>=${since} GROUP BY s.day ORDER BY s.day`, ...a);
  const prevSeries = all(`SELECT s.day, ${sums} ${from} AND s.day>=${prevFrom} AND s.day<${since} GROUP BY s.day ORDER BY s.day`, ...a);
  const totals = get(`SELECT ${sums} ${from} AND s.day>=${since}`, ...a)!;
  const prev = get(`SELECT ${sums} ${from} AND s.day>=${prevFrom} AND s.day<${since}`, ...a)!;

  const leadScope = `AND page_id IN (SELECT id FROM pages WHERE store_id=?)${pageId ? ' AND page_id=?' : ''}`;
  const sinceMs = Date.parse(`${new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10)}T00:00:00Z`);
  const leads = Number(get(`SELECT COUNT(*) n FROM leads WHERE workspace_id=? ${leadScope} AND created_at>=?`, ...a, sinceMs)?.n ?? 0);

  const dimFrom = `FROM stats_dim s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? ${scope} AND s.day>=${since}`;
  const dim = (name: string, limit = 30) => all(`SELECT s.key, SUM(s.views) views, SUM(s.ics) ics, SUM(s.orders) orders, SUM(s.revenue) revenue ${dimFrom} AND s.dim=? GROUP BY s.key ORDER BY views DESC, orders DESC LIMIT ${limit}`, ...a, name);
  const heat = all(`SELECT s.key, SUM(s.views) views ${dimFrom} AND s.dim='hw' GROUP BY s.key`, ...a);

  const pages = all(`SELECT p.id, p.name, p.slug, ${sums} FROM stats_daily s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? AND p.store_id=? AND s.day>=${since} GROUP BY p.id ORDER BY orders DESC, views DESC LIMIT 50`, ws, cc);
  const sources = all(`SELECT s.source, SUM(s.views) views, SUM(s.orders) orders FROM stats_source s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? ${scope} AND s.day>=${since} GROUP BY s.source ORDER BY views DESC LIMIT 15`, ...a);
  const currency = get(`SELECT o.currency FROM orders o JOIN pages p ON p.id=o.page_id WHERE o.workspace_id=? AND p.store_id=? AND o.currency IS NOT NULL ORDER BY o.created_at DESC LIMIT 1`, ws, cc)?.currency ?? '';

  // «فتح الكيبورد عند الضغط على اطلب»: visits and orders split by the setting each one ran with. Whatever the period
  // counted without the mark (before it existed, an older cached page, an order taken in the chat) is «unknown»: never guessed.
  // Visits: the beacon's mark (stats_dim, dim 'af'); the rest of the period's visits are unknown.
  // Orders: each order row's own autofocus column (orders that reached the OMS, by the day they were placed); NULL is unknown.
  const afViews = new Map(dim('af', 5).map((r) => [String(r.key), Number(r.views)]));
  const orderRows = all(`SELECT o.autofocus af, COUNT(*) n, COALESCE(SUM(o.total),0) revenue FROM orders o JOIN pages p ON p.id=o.page_id
    WHERE p.workspace_id=? AND p.store_id=? ${pageId ? 'AND o.page_id=?' : ''} AND o.status='sent' AND o.created_at>=? GROUP BY o.autofocus`, ...a, sinceMs);
  const ord = (af: number | null) => orderRows.find((r) => (r.af ?? null) === af) ?? { n: 0, revenue: 0 };
  const row = (key: string, views: number, o: Row) => ({ key, views, orders: Number(o.n), revenue: Number(o.revenue) });
  const on = row('on', afViews.get('on') ?? 0, ord(1)), off = row('off', afViews.get('off') ?? 0, ord(0));
  const unknown = row('unknown', Math.max(0, Number(totals.views) - on.views - off.views), ord(null));
  let now: boolean | null = null;
  if (pageId) {
    const p = get(`SELECT live FROM pages WHERE id=? AND workspace_id=?`, pageId, ws);
    try { now = p?.live ? (JSON.parse(p.live).sections ?? []).some((s: any) => s.type === 'form' && s.autoFocus === true) : null; } catch { now = null; }
  }
  const autoFocus = { now, rows: [on, off, unknown] };

  return c.json({
    days, currency, series, prevSeries, totals, prev, leads, autoFocus,
    dims: { country: dim('country'), device: dim('device', 5), os: dim('os', 8), app: dim('app', 16) },
    heat, pages, sources,
  });
});
