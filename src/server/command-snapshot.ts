// «مركز القيادة» door: GET /api/v1/command/snapshot (contracts/command-snapshot.v1.json). Read-only, aggregates only.
//
// pages_daily is one row per UTC day × page (a page has one country and one product), summed over A/B variants and stores:
//   visits          = stats_daily.views        — the analytics screen's «الزيارات»
//   orders          = stats_daily.orders       — the analytics screen's «طلبوا» (orders the OMS accepted)
//   abandoned_carts = leads created that day   — the analytics screen's `leads`, cut per day
//   recovered       = those same carts whose visitor ordered after all (leads.recovered_at), as /api/v1/leads/count counts it
// Same tables, same UTC days, same page→workspace join as admin-analytics.ts, so the numbers are the screen's numbers.
//
// A row is built field by field from the list below: nothing else can leave, whatever a query returns. No customer name,
// phone, address, city, notes, IP, visitor or cart row is ever read — leads are only counted.
import { all } from './db.ts';
import { orDefault } from './countries.ts';

export const SNAPSHOT_SYSTEM = 'pages';
export const SNAPSHOT_VERSION = 'v1';
export const MAX_SNAPSHOT_DAYS = 366;
/** The door's own limit per token, on top of the API-wide one: a snapshot is a heavier read, and the caller needs one a few times a day. */
export const SNAPSHOT_PER_MINUTE = 30;

export const PAGES_DAILY_KEYS = ['date', 'country', 'product', 'page', 'visits', 'orders', 'abandoned_carts', 'recovered'] as const;

export type PagesDailyRow = {
  date: string; country: string; product: string | null; page: string;
  visits: number; orders: number; abandoned_carts: number; recovered: number;
};

/** The only way a row is made. `r` may carry more than the contract allows (a careless query): the extras are dropped here. */
export function toRow(r: Record<string, unknown>): PagesDailyRow {
  return {
    date: String(r.date),
    country: orDefault(r.country),
    product: typeof r.product === 'string' && r.product ? r.product : null,
    page: String(r.page),
    visits: Number(r.visits) || 0,
    orders: Number(r.orders) || 0,
    abandoned_carts: Number(r.abandoned_carts) || 0,
    recovered: Number(r.recovered) || 0,
  };
}

const startOf = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** `from`..`to` inclusive, UTC days. Days and pages with no activity are left out, like /api/v1/analytics/daily. */
export function pagesDaily(workspaceId: string, from: string, to: string): PagesDailyRow[] {
  const rows = new Map<string, Record<string, unknown>>();
  const slot = (day: unknown, page: unknown, p: Record<string, unknown>) => {
    const k = `${day}|${page}`;
    let r = rows.get(k);
    if (!r) { r = { date: day, page, country: p.country, product: p.product_id, visits: 0, orders: 0, abandoned_carts: 0, recovered: 0 }; rows.set(k, r); }
    return r;
  };
  for (const s of all(`SELECT s.day, s.page_id, p.country, p.product_id, SUM(s.views) views, SUM(s.orders) orders
      FROM stats_daily s JOIN pages p ON p.id=s.page_id
      WHERE p.workspace_id=? AND s.day>=? AND s.day<=? GROUP BY s.day, s.page_id`, workspaceId, from, to)) {
    const r = slot(s.day, s.page_id, s);
    r.visits = s.views; r.orders = s.orders;
  }
  // Counts only: the cart's name, phone and city are never selected.
  for (const l of all(`SELECT strftime('%Y-%m-%d', l.created_at/1000, 'unixepoch') day, l.page_id, p.country, p.product_id,
        COUNT(*) carts, COALESCE(SUM(l.recovered_at IS NOT NULL),0) recovered
      FROM leads l JOIN pages p ON p.id=l.page_id
      WHERE p.workspace_id=? AND l.created_at>=? AND l.created_at<? GROUP BY day, l.page_id`, workspaceId, startOf(from), startOf(to) + 864e5)) {
    const r = slot(l.day, l.page_id, l);
    r.abandoned_carts = l.carts; r.recovered = l.recovered;
  }
  return [...rows.values()].map(toRow)
    .filter((r) => r.visits + r.orders + r.abandoned_carts + r.recovered > 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.country.localeCompare(b.country) || a.page.localeCompare(b.page));
}

export function snapshot(workspaceId: string, from: string, to: string, now = Date.now()) {
  return {
    system: SNAPSHOT_SYSTEM,
    version: SNAPSHOT_VERSION,
    generated_at: new Date(now).toISOString(),
    range: { from, to },
    data: { pages_daily: pagesDaily(workspaceId, from, to) },
  };
}
