// The analytics screen: one period against the one before it, the funnel, and who the visitors were.
import { adminApp } from './admin.ts';
import { all, get, type Row } from './db.ts';

const METRICS = ['visitors', 'views', 'ics', 'orders', 'revenue', 'confirmed', 'delivered', 'cancelled', 'returned'] as const;
const sums = METRICS.map((m) => `COALESCE(SUM(s.${m}),0) ${m}`).join(', ');

adminApp.get('/analytics', (c) => {
  const ws = (c.get('user') as Row).workspace_id;
  const days = Math.min(90, Math.max(1, Math.round(Number(c.req.query('days') ?? 30)) || 30));
  const pageId = c.req.query('pageId') ?? '';
  const scope = pageId ? 'AND s.page_id=?' : '';
  const a = pageId ? [ws, pageId] : [ws];
  const since = `date('now','-${days - 1} day')`;
  const prevFrom = `date('now','-${days * 2 - 1} day')`;
  const from = `FROM stats_daily s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? ${scope}`;

  const series = all(`SELECT s.day, ${sums} ${from} AND s.day>=${since} GROUP BY s.day ORDER BY s.day`, ...a);
  const prevSeries = all(`SELECT s.day, ${sums} ${from} AND s.day>=${prevFrom} AND s.day<${since} GROUP BY s.day ORDER BY s.day`, ...a);
  const totals = get(`SELECT ${sums} ${from} AND s.day>=${since}`, ...a)!;
  const prev = get(`SELECT ${sums} ${from} AND s.day>=${prevFrom} AND s.day<${since}`, ...a)!;

  const leadScope = pageId ? 'AND page_id=?' : '';
  const sinceMs = Date.parse(`${new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10)}T00:00:00Z`);
  const leads = Number(get(`SELECT COUNT(*) n FROM leads WHERE workspace_id=? ${leadScope} AND created_at>=?`, ...a, sinceMs)?.n ?? 0);

  const dimFrom = `FROM stats_dim s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? ${scope} AND s.day>=${since}`;
  const dim = (name: string, limit = 30) => all(`SELECT s.key, SUM(s.views) views, SUM(s.ics) ics, SUM(s.orders) orders, SUM(s.revenue) revenue ${dimFrom} AND s.dim=? GROUP BY s.key ORDER BY views DESC, orders DESC LIMIT ${limit}`, ...a, name);
  const heat = all(`SELECT s.key, SUM(s.views) views ${dimFrom} AND s.dim='hw' GROUP BY s.key`, ...a);

  const pages = all(`SELECT p.id, p.name, p.slug, ${sums} FROM stats_daily s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? AND s.day>=${since} GROUP BY p.id ORDER BY orders DESC, views DESC LIMIT 50`, ws);
  const sources = all(`SELECT s.source, SUM(s.views) views, SUM(s.orders) orders FROM stats_source s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? ${scope} AND s.day>=${since} GROUP BY s.source ORDER BY views DESC LIMIT 15`, ...a);
  const currency = get(`SELECT currency FROM orders WHERE workspace_id=? AND currency IS NOT NULL ORDER BY created_at DESC LIMIT 1`, ws)?.currency ?? '';

  return c.json({
    days, currency, series, prevSeries, totals, prev, leads,
    dims: { country: dim('country'), device: dim('device', 5), os: dim('os', 8), app: dim('app', 16) },
    heat, pages, sources,
  });
});
